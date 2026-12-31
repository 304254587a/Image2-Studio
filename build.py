"""Build the self-contained x64 launcher directly from this source directory."""
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib, json, os, subprocess, sys, zipfile

ROOT = Path(__file__).resolve().parent
VERSION = '3.8.0'
NAME = f'Image2-Studio-{VERSION}-Windows-x64.exe'
PINNED = {
    'node.exe': '63c259c81e5d472b5f11c8d506070130cb04a1ecf84b80377a34ed6ec9048088',
    'cli-proxy-api-8.1.43.exe': 'f29bfb3ceec0b75931c6fad8eed50e55768a5fef4f7117293a39ee9e9e0d0fb4',
    'NODE-LICENSE.txt': '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18',
}

def contents():
    listing = (ROOT / 'files.txt').read_text('utf8').splitlines()
    if len(set(listing)) != len(listing):
        raise ValueError('Duplicate file in files.txt')
    for name in listing:
        if (not name.startswith('image2-studio/') or '..' in name or
                any(c in name for c in ':\\|\r\n') or name.endswith(('.log','.queue','.refs','.key','.env'))):
            raise ValueError('Unexpected input in files.txt: ' + name)
    return listing + list(PINNED) + ['desktop.mjs']

def build(out):
    out = out.resolve()
    out.mkdir(exist_ok=True, parents=True)
    result = out / NAME
    if result.exists():
        raise FileExistsError('Choose a new output directory to preserve the existing EXE.')
    compiler = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    if not compiler.is_file():
        raise FileNotFoundError(compiler)
    version = json.loads((ROOT / 'image2-studio/package.json').read_text('utf8'))['version']
    if version != VERSION:
        raise ValueError('Check application version.')
    with TemporaryDirectory(prefix='img2-build-', dir=out) as tmp:
        tmp = Path(tmp)
        exe, package, manifest = tmp / NAME, tmp / 'payload.zip', tmp / 'manifest.txt'
        records = []
        with zipfile.ZipFile(package,'x',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
            for name in contents():
                path = ROOT / name
                if path.resolve() != path or not path.is_file():
                    raise ValueError('Missing or linked input: ' + name)
                data = path.read_bytes()
                digest = hashlib.sha256(data).hexdigest()
                if name in PINNED and digest != PINNED[name]:
                    raise ValueError('Dependency mismatch: ' + name)
                records.append(f'{digest}|{len(data)}|{name}\n')
                z.writestr(name,data)
        manifest.write_text(''.join(records),encoding='utf8',newline='\n')
        with zipfile.ZipFile(package) as z:
            if z.testzip() or z.namelist() != contents():
                raise ValueError('Invalid payload')
        print('Verified',len(records),'embedded files.',flush=True)
        flags = ['/nologo','/target:winexe','/optimize+','/platform:x64','/codepage:65001',
                 '/reference:System.IO.Compression.dll','/reference:System.Windows.Forms.dll',
                 '/reference:System.Drawing.dll','/win32icon:App.ico','/resource:App.ico,brand',
                 f'/resource:{package},package',f'/resource:{manifest},manifest',f'/out:{exe}']
        env = dict(os.environ)
        subprocess.run([compiler,*flags,'Base.cs','Controls.cs'],cwd=ROOT,env=env,
                       check=True,creationflags=subprocess.CREATE_NO_WINDOW)
        # Keep legacy .NET Framework extraction paths below MAX_PATH.
        with TemporaryDirectory(prefix='i2-') as scratch:
            env.update(TMP=scratch, TEMP=scratch)
            subprocess.run([exe,'--self-test'],cwd=tmp,env=env,check=True,timeout=100,
                           creationflags=subprocess.CREATE_NO_WINDOW)
        print('Self-test passed: startup, images, local web, per-reference groups, shoe sets, gateway.',flush=True)
        exe.rename(result)
    print(result)

if __name__ == '__main__':
    build(Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'dist')

