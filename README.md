# Banqueo con Fuente

Aplicación web de estudio médico con generación de preguntas basada en tus propios apuntes (PDF, Word, PowerPoint, TXT o Markdown) y verificación textual de citas contra la fuente original.

## Características

- **1. Fuentes**: carga archivos `.pdf`, `.docx`, `.pptx`, `.txt`, `.md` o texto pegado.
- **2. Crear**: selecciona una o varias fuentes/temas para generar un banco combinado con Google Gemini (`gemini-3.5-flash-lite`, `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-4-carbon`).
- **3. Practicar**: modos Estudio (feedback inmediato con cita subrayada) y Examen, atajos de teclado (`A–E` / `1–5` y `Enter`), y seguimiento de aciertos.
- **Almacenamiento**: persistencia local compartida en disco (`.banqueo-data/`) mediante `server.js` + respaldo en IndexedDB, con opción de sincronización en **Google Firebase (Firestore + Google Auth)** desde **Configuración**.

## Ejecución local

Requiere Node.js 18+.

```powershell
$env:GEMINI_API_KEY="TU_CLAVE_DE_GEMINI"
node server.js
```

Luego abre `http://localhost:8080` en tu navegador.
