#!/usr/bin/env python3
"""Package reviewed Dev files locally. Never deploys, runs SQL or contacts Azure."""
import argparse, hashlib, json, os, platform, shutil, subprocess, tempfile, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def safe_path(root, name):
    rel = Path(name)
    if rel.is_absolute() or '..' in rel.parts: raise ValueError('Unsafe manifest path')
    candidate = root / rel
    if candidate.is_symlink() or not candidate.resolve().is_relative_to(root.resolve()):
        raise ValueError('Symlink/outside-root input: ' + name)
    if not candidate.is_file(): raise ValueError('Missing reviewed input: ' + name)
    return candidate

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True, help='New ZIP outside the repository; never overwritten')
    parser.add_argument('--profile', choices=['disabled','test'], default='disabled')
    parser.add_argument('--allow-native-rebuild', action='store_true', help='Record rebuilt .node differences; requires Linux runtime tests')
    args = parser.parse_args()
    node = subprocess.check_output(['node','--version'], text=True).strip()
    if node != 'v22.23.4' or platform.system() != 'Linux' or platform.machine() not in ('x86_64','AMD64'):
        raise ValueError('Use Node22.23.4 on Linux x64 (WSL2 supported)')
    config = json.loads((ROOT/'delivery/recipe.json').read_text())
    if config['kind'] != 'frontend' and args.profile != 'disabled':
        raise ValueError('Backend recipe never enables payments')
    output = Path(args.output).resolve()
    if output.exists() or output.is_relative_to(ROOT): raise ValueError('Output must be new and outside repository')
    output.parent.mkdir(parents=True, exist_ok=True)
    ref = json.loads((ROOT/'delivery'/config['references'][args.profile]).read_text())
    expected = ref['files']
    env = {k:v for k,v in os.environ.items() if not k.startswith('REACT_APP_')}
    native_changes = []; install_metadata_changes = []
    with tempfile.TemporaryDirectory(prefix='aa-dev-package-') as work:
        work = Path(work); build = work/'generated'; stage=work/'stage';stage.mkdir()
        if config['kind']=='frontend':
            # Avoid reading accidental local secrets or production build overrides.
            for p in ROOT.glob('.env*'):
                if p.is_file() and not p.name.endswith('.example'):
                    raise ValueError('Remove local .env files from this clean build checkout')
            cfg = json.loads((ROOT/'delivery'/('config-'+args.profile+'.json')).read_text())
            env.update({k:cfg[k] for k in sorted(cfg) if k.startswith('REACT_APP_')})
            # Reviewed disabled build omitted MODE; its gate remains false.
            if args.profile=='disabled': env.pop('REACT_APP_IZIPAY_MODE',None)
            subprocess.run(['node','node_modules/vite/bin/vite.js','build','--mode','production','--outDir',str(build)],cwd=ROOT,env=env,check=True)
            actual_assets={str(p.relative_to(build)) for p in (build/'assets').rglob('*') if p.is_file()}
            wanted_assets={n.removeprefix('build/') for n in expected if n.startswith('build/assets/')}
            if actual_assets != wanted_assets: raise ValueError('Built asset set differs from reviewed v3; review required')
        for name, sha in sorted(expected.items()):
            if config['kind']=='frontend':
                if name=='build/manifest.json': source=ROOT/'delivery/web-manifest.json'
                elif name=='dev-build-config.json': source=ROOT/'delivery'/('config-'+args.profile+'.json')
                elif name.startswith('build/'): source=safe_path(build,name.removeprefix('build/'))
                else: source=safe_path(ROOT/'runtime',name)
            else: source=safe_path(ROOT,name)
            actual = digest(source)
            if actual != sha:
                if name=='node_modules/.package-lock.json':
                    install_metadata_changes.append(name)
                elif args.allow_native_rebuild and name.endswith('.node'):
                    native_changes.append({'path':name,'reviewed':sha,'rebuilt':actual})
                else: raise ValueError('Reviewed file hash mismatch: '+name)
            target=stage/name;target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(source,target)
        if native_changes:
            if config['kind']=='frontend': raise ValueError('Unexpected frontend native module')
            subprocess.run(['node','-e',config['native_load_test']],cwd=stage,check=True)
        files={str(p.relative_to(stage)):digest(p) for p in sorted(stage.rglob('*')) if p.is_file()}
        receipt={'service':config['service'],'node':node,'platform':'linux-x64','profile':args.profile,
                 'base_commit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip(),
                 'working_tree_dirty':bool(subprocess.check_output(['git','status','--porcelain'],cwd=ROOT,text=True).strip()),
                 'native_changes_requiring_target_validation':native_changes,'install_metadata_changes':install_metadata_changes,'files':files,
                 'deployed':False,'migrations_executed':False}
        (stage/'release-manifest.json').write_text(json.dumps(receipt,indent=2)+'\n')
        (stage/'SHA256SUMS').write_text(''.join(h+'  '+n+'\n' for n,h in files.items()))
        # Fixed timestamps yield a stable ZIP for identical contents, but reference ZIP timestamps differ.
        with zipfile.ZipFile(output,'x',zipfile.ZIP_DEFLATED) as z:
            for p in sorted(stage.rglob('*')):
                if p.is_file():
                    info=zipfile.ZipInfo(str(p.relative_to(stage)),date_time=(2026,11,1,0,0,0))
                    info.compress_type=zipfile.ZIP_DEFLATED
                    info.external_attr=(0o100644 << 16)
                    z.writestr(info,p.read_bytes())
        print(json.dumps({'output':str(output),'bytes':output.stat().st_size,'sha256':digest(output),
                          'payload_files':len(files),'native_changes':len(native_changes),'deployed':False}))
if __name__=='__main__': main()
