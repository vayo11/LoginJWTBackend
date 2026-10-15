#!/usr/bin/env python3
"""Hash-checked, manifest-exact extraction of the frozen test-input archive only."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import stat
import zipfile


def sha(data):
    return hashlib.sha256(data).hexdigest()


def safe_name(name):
    p = PurePosixPath(name)
    return (isinstance(name, str) and bool(name) and not p.is_absolute()
            and str(p) == name and all(s not in ('', '.', '..') for s in p.parts)
            and '\\' not in name and '\x00' not in name and ':' not in name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--archive-sha256', required=True)
    parser.add_argument('--manifest-sha256', required=True)
    args = parser.parse_args()
    for label, value in [('archive', args.archive_sha256), ('manifest', args.manifest_sha256)]:
        if len(value) != 64 or any(c not in '0123456789abcdef' for c in value):
            raise SystemExit('Invalid expected ' + label + ' SHA-256')
    archive = args.archive.read_bytes()
    raw_manifest = args.manifest.read_bytes()
    if sha(archive) != args.archive_sha256 or sha(raw_manifest) != args.manifest_sha256:
        raise SystemExit('Archive or manifest hash mismatch')
    manifest = json.loads(raw_manifest)
    rows = manifest['files']
    if not isinstance(rows, list) or not 1 <= len(rows) <= 1000:
        raise SystemExit('Invalid member count')
    expected = {}
    for row in rows:
        name, length, digest = row['path'], row['bytes'], row['sha256']
        if (not safe_name(name) or name in expected or not isinstance(length, int)
                or isinstance(length, bool) or not 0 <= length <= 16 * 1024 * 1024
                or len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest)):
            raise SystemExit('Unsafe or invalid manifest entry')
        expected[name] = row
    if sum(row['bytes'] for row in rows) > 32 * 1024 * 1024:
        raise SystemExit('Excessive uncompressed size')
    target = args.destination.absolute()
    if target.exists() or target.is_symlink():
        raise SystemExit('Destination must not already exist')
    # Reject symlink ancestors; never write through an existing redirected path.
    for parent in [target.parent, *target.parent.parents]:
        if parent.is_symlink():
            raise SystemExit('Symlink destination ancestor')
    checked = {}
    with zipfile.ZipFile(args.archive) as z:
        infos = z.infolist()
        names = [i.filename for i in infos]
        if len(names) != len(set(names)) or set(names) != set(expected):
            raise SystemExit('Archive member set differs from exact manifest')
        for info in infos:
            mode = info.external_attr >> 16
            if (not safe_name(info.filename) or info.is_dir() or info.flag_bits & 1
                    or stat.S_IFMT(mode) not in (0, stat.S_IFREG)
                    or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    or info.file_size != expected[info.filename]['bytes']):
                raise SystemExit('Unsafe archive metadata')
            with z.open(info) as member:
                data = member.read(expected[info.filename]['bytes'] + 1)
            if len(data) != expected[info.filename]['bytes'] or sha(data) != expected[info.filename]['sha256']:
                raise SystemExit('Member integrity mismatch: ' + info.filename)
            checked[info.filename] = data
    target.mkdir(mode=0o700, parents=False)
    for name, data in checked.items():
        dest = target.joinpath(*PurePosixPath(name).parts)
        dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with dest.open('xb') as handle:
            handle.write(data)
        os.chmod(dest, 0o600)
    actual = {str(p.relative_to(target)): p for p in target.rglob('*') if p.is_file()}
    if set(actual) != set(expected) or any(sha(p.read_bytes()) != expected[n]['sha256'] for n,p in actual.items()):
        raise SystemExit('Post-extraction verification failed')
    print(json.dumps({'status':'verified','files':len(actual),'bytes':sum(r['bytes'] for r in rows),
                      'archive_sha256':args.archive_sha256,'manifest_sha256':args.manifest_sha256}))


if __name__ == '__main__':
    main()
