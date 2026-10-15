#!/usr/bin/env python3
"""Verify this frozen archive, then extract only listed regular files to a new directory."""
import hashlib
import io
import json
import pathlib
import stat
import sys
import zipfile

ARCHIVE_SHA256 = '59b6b00f61f3288eb216413f96871efa7f64e3ecdfb593bada99b583212270f7'
MANIFEST_SHA256 = 'b5c7a614aad50f3f3bec969d1b56e96b1b8d2a233aad08423c5bb0a8df77ad02'
ROOT = 'crossservice-runtime-20261014'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe_relative(name):
    parts = name.split('/')
    if '\\' in name or '\x00' in name or any(part in ('', '.', '..') or ':' in part for part in parts):
        raise ValueError('Unsafe archive path')
    if any(part in ('.env', '.git', 'node_modules', 'cache', 'results') or part.startswith('.env.') for part in parts):
        raise ValueError('Forbidden payload member')
    return pathlib.Path(*parts)


def main():
    if len(sys.argv) != 3:
        raise SystemExit('Usage: python safe_extract.py ARCHIVE_ZIP NEW_OUTPUT_DIRECTORY')
    archive = pathlib.Path(sys.argv[1]).read_bytes()
    if len(archive) != 145962 or digest(archive) != ARCHIVE_SHA256:
        raise ValueError('Archive size or SHA-256 mismatch')
    destination = pathlib.Path(sys.argv[2]).absolute()
    if destination.exists() or destination.is_symlink():
        raise ValueError('Output directory must not already exist')
    verified = []
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        entries = z.infolist()
        names = [entry.filename for entry in entries]
        if len(entries) != 39 or len(set(names)) != len(names):
            raise ValueError('Unexpected or duplicate archive members')
        if sum(entry.file_size for entry in entries) != 482738:
            raise ValueError('Unexpected expanded size')
        for entry in entries:
            safe_relative(entry.filename)
            if not entry.filename.startswith(ROOT + '/') or entry.flag_bits & 1:
                raise ValueError('Wrong root or encrypted member')
            if stat.S_IFMT(entry.external_attr >> 16) != stat.S_IFREG or entry.is_dir():
                raise ValueError('Only regular files are allowed')
            if entry.file_size > 1048576:
                raise ValueError('Oversized member')
        manifest_name = ROOT + '/SAFE_EXTRACT_MANIFEST.json'
        manifest_bytes = z.read(manifest_name)
        if digest(manifest_bytes) != MANIFEST_SHA256:
            raise ValueError('Safe extraction manifest SHA-256 mismatch')
        manifest = json.loads(manifest_bytes)
        if manifest['archiveRoot'] != ROOT or len(manifest['files']) != 38:
            raise ValueError('Unexpected manifest structure')
        permitted = {ROOT + '/' + item['path'] for item in manifest['files']}
        if set(names) != permitted | {manifest_name} or len(permitted) != 38:
            raise ValueError('Unlisted or missing payload member')
        for item in manifest['files']:
            relative = safe_relative(item['path'])
            data = z.read(ROOT + '/' + item['path'])
            if len(data) != item['bytes'] or digest(data) != item['sha256']:
                raise ValueError('Payload size or SHA-256 mismatch')
            verified.append((relative, data))
        verified.append((pathlib.Path('SAFE_EXTRACT_MANIFEST.json'), manifest_bytes))
    # Nothing is written until every member has passed verification.
    destination.mkdir(parents=False, exist_ok=False)
    for relative, data in verified:
        target = destination / ROOT / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as stream:
            stream.write(data)
    print('Verified and extracted 39 regular files to ' + str(destination / ROOT))


if __name__ == '__main__':
    main()
