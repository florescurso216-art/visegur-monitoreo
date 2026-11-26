// Ajusta el proyecto Android generado por Capacitor: firma fija, versión, permisos e ícono.
const fs = require('fs'), path = require('path');
const run = process.env.GITHUB_RUN_NUMBER || '1';
const gradle = 'android/app/build.gradle';
let g = fs.readFileSync(gradle, 'utf8');
g = g.replace(/versionCode \d+/, `versionCode ${100 + Number(run)}`).replace(/versionName "[^"]*"/, `versionName "1.0.${run}"`);
if (!g.includes('signingConfigs')) {
  g = g.replace(/buildTypes \{/, `signingConfigs {
        release {
            storeFile file("../../keystore/visegur-monitoreo.jks")
            storePassword "visegur2026"
            keyAlias "visegur"
            keyPassword "visegur2026"
        }
    }
    buildTypes {`);
  g = g.replace(/release \{\s*\n(\s*)minifyEnabled false/, (m, sp) => `release {\n${sp}signingConfig signingConfigs.release\n${sp}minifyEnabled false`);
}
fs.writeFileSync(gradle, g);

const man = 'android/app/src/main/AndroidManifest.xml';
let m = fs.readFileSync(man, 'utf8');
const perms = ['<uses-permission android:name="android.permission.CAMERA" />', '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />', '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />'];
for (const p of perms) if (!m.includes(p.split('"')[1])) m = m.replace('</manifest>', `    ${p}\n</manifest>`);
fs.writeFileSync(man, m);

// Ícono: reemplaza los PNG y quita el ícono adaptativo por defecto.
const res = 'android/app/src/main/res';
fs.rmSync(path.join(res, 'mipmap-anydpi-v26'), { recursive: true, force: true });
for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
  const src = path.join('android-res', `ic_${d}.png`), dst = path.join(res, `mipmap-${d}`);
  if (!fs.existsSync(src)) continue;
  for (const n of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) fs.copyFileSync(src, path.join(dst, n));
}
console.log('Proyecto Android preparado. Versión 1.0.' + run);
