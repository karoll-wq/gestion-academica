// Sirve el frontend y reenvía /api/* al json-server (que queda solo en tu equipo).
// Uso: node proxy.js
const http = require("http");
const fs = require("fs");
const path = require("path");

const PUERTO = 8080;                 // el túnel apunta a este puerto
const API_HOST = "127.0.0.1";
const API_PUERTO = 3000;             // puerto de json-server (no se expone)
const CARPETA = path.join(__dirname, "frontend");

const TIPOS = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function texto(res, codigo, mensaje) {
  res.writeHead(codigo, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(mensaje);
}

http
  .createServer((req, res) => {
    // 1) Datos: /api/programas -> http://127.0.0.1:3000/programas
    if (req.url.startsWith("/api/")) {
      const destino = http.request(
        {
          host: API_HOST,
          port: API_PUERTO,
          path: req.url.slice(4),
          method: req.method,
          headers: { ...req.headers, host: `${API_HOST}:${API_PUERTO}` },
        },
        (r) => {
          res.writeHead(r.statusCode, r.headers);
          r.pipe(res);
        }
      );
      destino.on("error", () => texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?"));
      req.pipe(destino);
      return;
    }

    // 2) Archivos del frontend
    let ruta;
    try {
      ruta = decodeURIComponent(new URL(req.url, "http://x").pathname);
    } catch {
      return texto(res, 400, "Dirección no válida");
    }
    if (ruta.endsWith("/")) ruta += "index.html";
    const archivo = path.join(CARPETA, ruta);
    if (archivo !== CARPETA && !archivo.startsWith(CARPETA + path.sep)) return texto(res, 403, "Acceso denegado");

    fs.readFile(archivo, (err, datos) => {
      if (err) return texto(res, 404, "No encontrado");
      res.writeHead(200, {
        "Content-Type": TIPOS[path.extname(archivo)] || "application/octet-stream",
        "Cache-Control": "no-cache",
      });
      res.end(datos);
    });
  })
  .listen(PUERTO, () => console.log(`Frontend en http://localhost:${PUERTO}  (API privada en el puerto ${API_PUERTO})`));