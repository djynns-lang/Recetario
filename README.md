# Recetario

PWA que convierte una vídeo receta en una receta de texto (ingredientes, preparación y consejos) usando Google Gemini.

## Cómo funciona

- **YouTube**: pega el enlace y listo. Gemini ve el vídeo directamente.
- **TikTok, Instagram y otras webs**: pega el enlace y Gemini leerá la descripción de la página. Si no basta, descarga el vídeo y súbelo con «Subir un vídeo».
- **Compartir (Android)**: con la app instalada, desde YouTube o TikTok pulsa Compartir → Recetario y el enlace se rellena solo.
- Las recetas se guardan en el propio dispositivo (pestaña «Mis recetas»).
- **Copia de seguridad**: en «Mis recetas», *Exportar* genera un archivo `recetario-AAAA-MM-DD.json` con todas las recetas. En el móvil se abre la hoja de compartir para guardarlo en Archivos o Drive, o enviarlo. *Importar* carga ese archivo en otro dispositivo; las recetas que ya existen no se duplican.

## Clave de Gemini

1. Entra en https://aistudio.google.com/apikey y crea una clave. Es gratis con límites de uso.
2. En la app, pulsa el engranaje y pégala.

La clave se guarda solo en el navegador del dispositivo y nunca se sube a GitHub. Como la app es para uso personal, no compartas el dispositivo desbloqueado con esa clave, y si la expones, revócala en AI Studio.

## Publicar en GitHub Pages

1. Crea un repositorio en GitHub, por ejemplo `recetario`.
2. Sube estos archivos a la raíz del repositorio (`index.html`, `app.js`, `styles.css`, `manifest.json`, `sw.js` y la carpeta `icons/`).
3. En el repositorio: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, rama `main`, carpeta `/ (root)`.
4. En uno o dos minutos estará en `https://TU_USUARIO.github.io/recetario/`.

## Instalar en el móvil

- **iPhone/iPad (Safari)**: Compartir → «Añadir a pantalla de inicio».
- **Android (Chrome)**: menú ⋮ → «Instalar app» o «Añadir a pantalla de inicio».

## Actualizar la app

Cuando cambies archivos, sube la versión en `sw.js` (`recetario-v1` → `recetario-v2`) para que los móviles descarguen la nueva versión.

## Probar en local

```
python -m http.server 8765
```

Y abre http://localhost:8765.
