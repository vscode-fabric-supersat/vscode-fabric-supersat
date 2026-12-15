# Copies a built .vsix with another version: only the version in extension/package.json and in
# extension.vsixmanifest changes, and for a beta (X.Y.Z-beta.N) its README's test results badges,
# which read their minor's folder on the docs site (vX.Y/), read the beta's (vX.Y-beta.N/), as its
# docs' home page does (see scripts/docs-site.mjs); every other file, the code included, is copied
# byte for byte.
# The Release workflow stamps a beta's version on the CI build this way, so a beta is the very
# build its final release ships, without building again.
#
#   python3 scripts/vsix-version.py <in.vsix> <out.vsix> <version>
#
# Python's standard library, because the release job installs no Node packages.
import json
import re
import sys
import zipfile

src, dst, version = sys.argv[1:4]
# Semver, as VS Code requires (it won't install 1.0.0-beta.01: no leading zeros).
if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-beta\.[1-9]\d*)?', version):
    sys.exit(f'Not a version: {version}')

STAMPS = {
    # The first "version" in package.json is the top-level one.
    'extension/package.json': rb'("version"\s*:\s*")[^"]*(")',
    'extension.vsixmanifest': rb'(<Identity\s[^>]*?Version=")[^"]*(")',
}
m = re.fullmatch(r'(\d+)\.(\d+)\.\d+-beta\.(\d+)', version)
# README.md is extension/readme.md in a .vsix. It may have no badges (nothing to change).
BADGES = ('extension/readme.md', rb'(github\.io/vscode-fabric-supersat/)v\d+\.\d+(/tests[a-z0-9.-]*\.json)',
          f'v{m[1]}.{m[2]}-beta.{m[3]}'.encode()) if m else None

stamped = set()
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, 'w') as zout:
    for info in zin.infolist():
        data = zin.read(info)
        if info.filename in STAMPS:
            data, n = re.subn(STAMPS[info.filename], rb'\g<1>' + version.encode() + rb'\g<2>', data, count=1)
            if n != 1:
                sys.exit(f'No version found in {info.filename}')
            stamped.add(info.filename)
        elif BADGES and info.filename == BADGES[0]:
            data = re.sub(BADGES[1], rb'\g<1>' + BADGES[2] + rb'\g<2>', data)
        zout.writestr(info, data)  # info keeps the entry's name, date and compression

missing = STAMPS.keys() - stamped
if missing:
    sys.exit(f'Not in the .vsix: {", ".join(sorted(missing))}')
with zipfile.ZipFile(dst) as z:
    if json.loads(z.read('extension/package.json'))['version'] != version:
        sys.exit('package.json has another version after stamping')
print(f'{dst}: version {version}')
