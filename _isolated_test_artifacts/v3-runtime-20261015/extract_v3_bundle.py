"""Safe task-local extraction: python extract_bundle.py ZIP EXPECTED_SHA256 NEW_DIR."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import stat
import sys
import zipfile

archive, expected, destination = sys.argv[1:]
raw = Path(archive).read_bytes()
assert len(raw) <= 2_000_000
assert len(expected) == 64 and hashlib.sha256(raw).hexdigest() == expected
target = Path(destination)
assert not target.exists(), 'Destination must be new, not an app directory'
with zipfile.ZipFile(archive) as zipped:
    entries = zipped.infolist()
    assert 1 <= len(entries) <= 100
    names = [entry.filename for entry in entries]
    assert len(set(names)) == len(names)
    assert sum(entry.file_size for entry in entries) <= 2_000_000
    for entry in entries:
        name = PurePosixPath(entry.filename)
        assert not name.is_absolute() and '..' not in name.parts and '\\' not in entry.filename
        assert not entry.is_dir() and entry.file_size <= 200_000
        mode = entry.external_attr >> 16
        assert not stat.S_ISLNK(mode)
    manifest = json.loads(zipped.read('SHA256.json'))
    assert set(names) == set(manifest) | {'SHA256.json'}
    contents = {}
    for name, expected_file in manifest.items():
        data = zipped.read(name)
        assert hashlib.sha256(data).hexdigest() == expected_file, name
        contents[name] = data
    contents['SHA256.json'] = zipped.read('SHA256.json')
    target.mkdir(parents=True, mode=0o700)
    root = target.resolve()
    for name, data in contents.items():
        output = target / name
        assert output.resolve().is_relative_to(root)
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open('xb') as stream:
            stream.write(data)
print('Verified all hashes; extracted into a new task-local directory.')
