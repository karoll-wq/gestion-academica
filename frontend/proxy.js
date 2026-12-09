// Sirve el frontend y reenvía /api/* al json-server (que queda solo en tu equipo).
// Uso: node proxy.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const {
  COLECCIONES,
  validarEscritura,
  validarBorrado,
  crearRateLimiter,
} = require("./seguridad-api");

const HOST = process.env.HOST || "127.0.0.1";
const PUERTO = Number(process.env.PORT) || 8080; // el túnel apunta a este puerto
const API_HOST = "127.0.0.1";
const API_PUERTO = 3000; // puerto de json-server (no se expone)
const CARPETA = path.join(__dirname, "frontend");

const MAX_BODY_BYTES = 64 * 1024; // 64 KB
const TIMEOUT_UPSTREAM_MS = 5000;

const agenteApi = new http.Agent({
  keepAlive: true,
  maxSockets: 64,
  maxFreeSockets: 16,
});

const permitirPeticion = crearRateLimiter({
  ventanaMs: 10_000,
  maxPeticiones: 150,
});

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

const CABECERAS_SEGURIDAD = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

const CSP_HTML =
  "default-src 'self'; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src 'self' https://fonts.gstatic.com; " +
  "script-src 'self'; " +
  "connect-src 'self'; " +
  "img-src 'self' data:; " +
  "object-src 'none'; " +
  "base-uri 'self'; " +
  "frame-ancestors 'none'";

function texto(res, codigo, mensaje, extraHeaders = {}) {
  if (res.headersSent) return;
  res.writeHead(codigo, {
    "Content-Type": "text/plain; charset=utf-8",
    ...CABECERAS_SEGURIDAD,
    ...extraHeaders,
  });
  res.end(mensaje);
}

function jsonRespuesta(res, codigo, cuerpo, extraHeaders = {}) {
  if (res.headersSent) return;
  res.writeHead(codigo, {
    "Content-Type": "application/json; charset=utf-8",
    ...CABECERAS_SEGURIDAD,
    ...extraHeaders,
  });
  res.end(JSON.stringify(cuerpo));
}

function leerCuerpoJson(req) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers["content-length"]);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      req.resume();
      reject({ status: 413, message: "El cuerpo de la petición excede el límite de 64 KB." });
      return;
    }

    let total = 0;
    const partes = [];
    let terminado = false;

    req.on("data", (chunk) => {
      if (terminado) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        terminado = true;
        req.resume();
        reject({ status: 413, message: "El cuerpo de la petición excede el límite de 64 KB." });
        return;
      }
      partes.push(chunk);
    });

    req.on("end", () => {
      if (terminado) return;
      terminado = true;
      const crudo = Buffer.concat(partes).toString("utf8").trim();
      if (!crudo) {
        reject({ status: 400, message: "El cuerpo JSON es obligatorio." });
        return;
      }
      try {
        const parsed = JSON.parse(crudo);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject({ status: 400, message: "El cuerpo debe ser un objeto JSON válido." });
          return;
        }
        resolve(parsed);
      } catch {
        reject({ status: 400, message: "JSON malformado." });
      }
    });

    req.on("error", () => {
      if (terminado) return;
      terminado = true;
      reject({ status: 400, message: "Error al leer el cuerpo de la petición." });
    });
  });
}

function consultarApiJson(ruta) {
  return new Promise((resolve, reject) => {
    const reqApi = http.request(
      {
        host: API_HOST,
        port: API_PUERTO,
        path: ruta,
        method: "GET",
        agent: agenteApi,
        headers: { accept: "application/json" },
      },
      (r) => {
        const chunks = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(new Error("Respuesta inválida de json-server"));
          }
        });
      }
    );
    reqApi.setTimeout(TIMEOUT_UPSTREAM_MS, () => reqApi.destroy(new Error("Timeout")));
    reqApi.on("error", reject);
    reqApi.end();
  });
}

// Cola serializada para evitar condiciones de carrera (TOCTOU) en escrituras concurrentes
let colaEscritura = Promise.resolve();
function encolarEscritura(tarea) {
  const siguiente = colaEscritura.then(tarea, tarea);
  colaEscritura = siguiente.catch(() => {});
  return siguiente;
}

function reenviarAApi(req, res, rutaDestino, cuerpoSerializado = null, metodoOverride = null) {
  const headers = {
    host: `${API_HOST}:${API_PUERTO}`,
    accept: req.headers.accept || "application/json",
  };
  if (cuerpoSerializado !== null) {
    headers["content-type"] = "application/json; charset=utf-8";
    headers["content-length"] = Buffer.byteLength(cuerpoSerializado);
  }

  const destino = http.request(
    {
      host: API_HOST,
      port: API_PUERTO,
      path: rutaDestino,
      method: metodoOverride || req.method,
      agent: agenteApi,
      headers,
    },
    (r) => {
      res.writeHead(r.statusCode, { ...r.headers, ...CABECERAS_SEGURIDAD });
      r.pipe(res);
    }
  );

  destino.setTimeout(TIMEOUT_UPSTREAM_MS, () => {
    destino.destroy();
    texto(res, 504, "Tiempo de espera agotado al consultar el servidor de datos.");
  });

  destino.on("error", () => {
    texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?");
  });

  req.on("aborted", () => destino.destroy());
  res.on("close", () => {
    if (!res.writableEnded) destino.destroy();
  });

  if (cuerpoSerializado !== null) {
    destino.end(cuerpoSerializado);
  } else {
    destino.end();
  }
}

function responderGetSinEliminados(req, res, rutaDestino, esElementoIndividual) {
  const reqApi = http.request(
    {
      host: API_HOST,
      port: API_PUERTO,
      path: rutaDestino,
      method: "GET",
      agent: agenteApi,
      headers: { accept: req.headers.accept || "application/json" },
    },
    (r) => {
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => {
        const crudo = Buffer.concat(chunks).toString("utf8");
        if (r.statusCode !== 200) {
          res.writeHead(r.statusCode, { ...r.headers, ...CABECERAS_SEGURIDAD });
          res.end(crudo);
          return;
        }
        try {
          const data = JSON.parse(crudo);
          if (esElementoIndividual) {
            if (data && data.eliminado === true) {
              return jsonRespuesta(res, 404, { error: "Registro no encontrado." });
            }
            return jsonRespuesta(res, 200, data);
          }
          const filtrado = Array.isArray(data)
            ? data.filter((x) => !x?.eliminado)
            : data && Array.isArray(data.data)
              ? { ...data, data: data.data.filter((x) => !x?.eliminado) }
              : data;
          return jsonRespuesta(res, 200, filtrado);
        } catch {
          res.writeHead(r.statusCode, { ...r.headers, ...CABECERAS_SEGURIDAD });
          res.end(crudo);
        }
      });
    }
  );
  reqApi.setTimeout(TIMEOUT_UPSTREAM_MS, () => {
    reqApi.destroy();
    texto(res, 504, "Tiempo de espera agotado al consultar el servidor de datos.");
  });
  reqApi.on("error", () => {
    texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?");
  });
  req.on("aborted", () => reqApi.destroy());
  reqApi.end();
}

async function manejarApi(req, res, urlObj) {
  const ip = req.socket.remoteAddress || "desconocida";
  const cuota = permitirPeticion(ip);
  if (!cuota.permitido) {
    return jsonRespuesta(
      res,
      429,
      { error: "Demasiadas peticiones. Intenta de nuevo en unos segundos." },
      { "Retry-After": String(cuota.retryAfter) }
    );
  }

  // Valida que la ruta sea exactamente /api/:coleccion o /api/:coleccion/:id (sin dobles barras)
  const coincidencia = /^\/api\/([a-z]+)(?:\/([^/]+))?$/.exec(urlObj.pathname);
  if (!coincidencia || !COLECCIONES.has(coincidencia[1])) {
    return jsonRespuesta(res, 404, { error: "Recurso de API no encontrado." });
  }

  const recurso = coincidencia[1];
  let id = null;
  if (coincidencia[2]) {
    try {
      id = decodeURIComponent(coincidencia[2]);
    } catch {
      return jsonRespuesta(res, 400, { error: "Identificador con codificación inválida." });
    }
  }
  const metodo = req.method.toUpperCase();

  // Las calificaciones no admiten DELETE para proteger la integridad del historial académico oficial.
  const permitidos = id
    ? recurso === "calificaciones"
      ? ["GET", "PUT", "PATCH"]
      : ["GET", "PUT", "PATCH", "DELETE"]
    : ["GET", "POST"];
  if (!permitidos.includes(metodo)) {
    return jsonRespuesta(
      res,
      405,
      { error: `Método ${metodo} no permitido para esta ruta.` },
      { Allow: permitidos.join(", ") }
    );
  }

  const incluirEliminados = urlObj.searchParams.get("incluirEliminados") === "1";
  const params = new URLSearchParams(urlObj.searchParams);
  params.delete("incluirEliminados");
  const queryLimpia = params.toString() ? `?${params.toString()}` : "";
  const rutaDestino = `/${recurso}${id ? `/${encodeURIComponent(id)}` : ""}${queryLimpia}`;

  if (metodo === "GET") {
    if (incluirEliminados) return reenviarAApi(req, res, rutaDestino);
    return responderGetSinEliminados(req, res, rutaDestino, Boolean(id));
  }

  // Eliminado suave (soft delete): valida dependencias y marca eliminado=true mediante PATCH en lugar de borrar el objeto.
  if (metodo === "DELETE") {
    try {
      const resultado = await encolarEscritura(() =>
        validarBorrado({ recurso, id, consultarApi: consultarApiJson })
      );
      if (resultado.status !== 200) {
        return jsonRespuesta(res, resultado.status, { error: resultado.error });
      }
      const marcaBorrado = JSON.stringify({
        eliminado: true,
        eliminadoEn: new Date().toISOString(),
      });
      return reenviarAApi(req, res, rutaDestino, marcaBorrado, "PATCH");
    } catch {
      return texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?");
    }
  }

  // POST, PUT, PATCH
  let cuerpo;
  try {
    cuerpo = await leerCuerpoJson(req);
  } catch (err) {
    const extra = err.status === 413 ? { Connection: "close" } : {};
    return jsonRespuesta(res, err.status || 400, { error: err.message || "Solicitud inválida." }, extra);
  }

  try {
    const validacion = await encolarEscritura(() =>
      validarEscritura({ recurso, metodo, id, cuerpo, consultarApi: consultarApiJson })
    );
    if (validacion.status !== 200) {
      return jsonRespuesta(res, validacion.status, { error: validacion.error });
    }
    return reenviarAApi(req, res, rutaDestino, JSON.stringify(validacion.payload));
  } catch {
    return texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?");
  }
}

const server = http.createServer((req, res) => {
  let urlObj;
  try {
    urlObj = new URL(req.url, "http://x");
  } catch {
    return texto(res, 400, "Dirección no válida");
  }

  // 1) Datos: /api/programas -> http://127.0.0.1:3000/programas
  if (urlObj.pathname === "/api" || urlObj.pathname.startsWith("/api/")) {
    manejarApi(req, res, urlObj).catch(() => {
      texto(res, 500, "Error interno al procesar la solicitud.");
    });
    return;
  }

  // 2) Archivos del frontend (solo GET/HEAD)
  if (!["GET", "HEAD"].includes(req.method.toUpperCase())) {
    return texto(res, 405, "Método no permitido", { Allow: "GET, HEAD" });
  }

  let ruta;
  try {
    ruta = decodeURIComponent(urlObj.pathname);
  } catch {
    return texto(res, 400, "Dirección no válida");
  }
  if (ruta.endsWith("/")) ruta += "index.html";
  const archivo = path.join(CARPETA, ruta);
  if (archivo !== CARPETA && !archivo.startsWith(CARPETA + path.sep)) {
    return texto(res, 403, "Acceso denegado");
  }

  fs.readFile(archivo, (err, datos) => {
    if (err) return texto(res, 404, "No encontrado");
    const ext = path.extname(archivo);
    const headers = {
      "Content-Type": TIPOS[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
      ...CABECERAS_SEGURIDAD,
    };
    if (ext === ".html") {
      headers["Content-Security-Policy"] = CSP_HTML;
    }
    res.writeHead(200, headers);
    res.end(req.method.toUpperCase() === "HEAD" ? undefined : datos);
  });
});

server.requestTimeout = 10_000;
server.headersTimeout = 5_000;

server.listen(PUERTO, HOST, () => {
  console.log(`Frontend en http://${HOST}:${PUERTO}  (API privada en el puerto ${API_PUERTO})`);
});
