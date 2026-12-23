// Sets the Windows .exe icon and version info without Wine (pure JS via resedit).
const path = require('path'), fs = require('fs');
exports.default = async function (ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const R = ResEdit.default || ResEdit;
  const exe = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.exe');
  const data = fs.readFileSync(exe);
  const exeObj = R.NtExecutable.from(data, { ignoreCert: true });
  const res = R.NtExecutableResource.from(exeObj);
  const iconFile = R.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'build', 'icon.ico')));
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, iconFile.icons.map(i => i.data));
  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0] || R.Resource.VersionInfo.createEmpty();
  const v = ctx.packager.appInfo.version.split('.').map(Number);
  vi.setFileVersion(v[0], v[1], v[2], 0, 1033); vi.setProductVersion(v[0], v[1], v[2], 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: 'Bloxio', FileDescription: 'Bloxio – Visual Coding & Robotics Studio (powered by WSRO)', CompanyName: 'World STEM & Robotics Olympiad (WSRO)',
    LegalCopyright: '© 2026 WSRO – MIT licence', OriginalFilename: 'Bloxio.exe', InternalName: 'Bloxio' });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exeObj);
  fs.writeFileSync(exe, Buffer.from(exeObj.generate()));
  console.log('  • afterPack: icon + version info set on', path.basename(exe));
};
