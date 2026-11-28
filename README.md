# VISEGUR MOBILE

App para el sector de Monitoreo del Hospital de Niños (VISEGUR S.A. · Supervisor: Flores Saúl).
Funciona **sin internet** en celular y tablet Android.

## Qué hace
- **Buscar teléfono**: 159 internos del Hospital Materno Infantil (Pediatría y Maternidad) ya cargados, más el número externo de Monitoreo (+54 388 424-5005). Busca por sector o por número.
- **Buscar cámara**: inventario con **varias fotos por cámara** (hasta 12; en la lista se ve solo la portada y al entrar se ven todas en galería), monitor, monitor, número, ubicación, sectores que conecta y estado. Cada cámara se identifica por **monitor + número**.
- **Claves de monitores**: protegidas con contraseña maestra (cifradas en el dispositivo, bloqueo tras 5 intentos, cierre por inactividad, registro de accesos). Solo el administrador modifica claves.
- **Importar PDF** de teléfonos con vista previa, detección de duplicados y revisión manual.
- **Descargas** en Excel y PDF (sin claves) y **copias de seguridad** para pasar los datos entre celular y tablet.

- **Activación**: una sola clave para todos los celulares, la misma que abre las contraseñas de los monitores.
- **Actualizaciones compartidas en ZIP**: cualquier usuario genera un ZIP (datos + fotos) y los demás lo importan. Se verifica la integridad, se muestra un resumen y nunca se borran registros; antes de importar se guarda una copia.

No se conecta a las cámaras ni muestra video.

## Cómo obtener el APK
Cada vez que se sube un cambio a `main`, GitHub Actions compila el APK firmado.
Descargalo desde **Releases** (o desde la pestaña **Actions → último build → Artifacts**).

El APK siempre se firma con la misma llave (`keystore/`), así que **cada versión nueva se instala encima de la anterior sin borrar los datos**. No borres ni cambies esa llave.

## Estructura
- `www/` — la aplicación (HTML, CSS y JavaScript; bibliotecas pdf.js y pdf-lib incluidas para funcionar sin internet).
- `www/seed.js` — listado inicial de internos (solo se carga la primera vez).
- `scripts/preparar-android.js` — firma, versión, permisos e ícono del APK.
- `.github/workflows/apk.yml` — compilación automática.
