// Sirve el frontend y expone la API REST (/api/*) con autenticación JWT, RBAC y validaciones
// reenviando la persistencia hacia json-server (que queda solo en tu equipo).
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
const {
  verificarPassword,
  firmarJwt,
  verificarJwt,
  revocarToken,
  extraerBearerToken,
  sanitizarUsuario,
  tienePermiso,
  obtenerPermisosDeRol,
  validarDatosUsuario,
} = require("./auth-api");

const HOST = process.env.HOST || "127.0.0.1";
const PUERTO = Number(process.env.PORT) || 8080; // el túnel apunta a este puerto
const API_HOST = process.env.API_HOST || "127.0.0.1";
const API_PUERTO = Number(process.env.API_PORT) || 3000; // puerto de json-server (no se expone)
const CARPETA = path.join(__dirname, "frontend");
const API_VERSION = "2.0.0";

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

// Límite más estricto para endpoints públicos de autenticación (mitigación de fuerza bruta)
const permitirAuth = crearRateLimiter({
  ventanaMs: 60_000,
  maxPeticiones: 30,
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

function peticionApiJson(ruta, { metodo = "GET", cuerpo = null } = {}) {
  return new Promise((resolve, reject) => {
    const serializado = cuerpo !== null ? JSON.stringify(cuerpo) : null;
    const headers = { accept: "application/json" };
    if (serializado !== null) {
      headers["content-type"] = "application/json; charset=utf-8";
      headers["content-length"] = Buffer.byteLength(serializado);
    }
    const reqApi = http.request(
      {
        host: API_HOST,
        port: API_PUERTO,
        path: ruta,
        method: metodo,
        agent: agenteApi,
        headers,
      },
      (r) => {
        const chunks = [];
        r.on("data", (c) => chunks.push(c));
        r.on("end", () => {
          const textoCrudo = Buffer.concat(chunks).toString("utf8");
          let data = null;
          try {
            data = textoCrudo ? JSON.parse(textoCrudo) : null;
          } catch {
            data = textoCrudo;
          }
          resolve({ status: r.statusCode, data });
        });
      }
    );
    reqApi.setTimeout(TIMEOUT_UPSTREAM_MS, () => reqApi.destroy(new Error("Timeout")));
    reqApi.on("error", reject);
    if (serializado !== null) reqApi.end(serializado);
    else reqApi.end();
  });
}

async function consultarApiJson(ruta) {
  const { status, data } = await peticionApiJson(ruta, { metodo: "GET" });
  if (status < 200 || status >= 300) {
    throw new Error(`Error upstream ${status}`);
  }
  return data;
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

/**
 * Autentica la petición mediante Bearer JWT y valida que el usuario siga activo en BD.
 */
async function autenticarPeticion(req) {
  const token = extraerBearerToken(req);
  if (!token) {
    return { ok: false, status: 401, error: "Autenticación requerida. Envía el encabezado Authorization: Bearer <token>." };
  }
  const verif = verificarJwt(token);
  if (!verif.ok) {
    return { ok: false, status: 401, error: verif.error };
  }
  let usuarios;
  try {
    usuarios = await consultarApiJson("/usuarios");
  } catch {
    return { ok: false, status: 502, error: "El servidor de datos no responde. ¿Está corriendo json-server?" };
  }
  const usuario = Array.isArray(usuarios)
    ? usuarios.find((u) => !u.eliminado && String(u.id) === String(verif.payload.sub))
    : null;
  if (!usuario) {
    return { ok: false, status: 401, error: "El usuario asociado al token ya no existe." };
  }
  if (usuario.estado !== true) {
    return { ok: false, status: 403, error: "La cuenta de usuario se encuentra inactiva." };
  }
  return { ok: true, usuario, payload: verif.payload };
}

/* ---------- Endpoints de Salud, Auth, Usuarios y Reportes ---------- */
async function manejarHealth(req, res) {
  if (req.method.toUpperCase() !== "GET") {
    return jsonRespuesta(res, 405, { error: "Método no permitido." }, { Allow: "GET" });
  }
  let dbConectada = false;
  let colecciones = 0;
  try {
    const [programas, usuarios] = await Promise.all([
      consultarApiJson("/programas"),
      consultarApiJson("/usuarios"),
    ]);
    dbConectada = Array.isArray(programas) && Array.isArray(usuarios);
    colecciones = COLECCIONES.size + 1;
  } catch {
    dbConectada = false;
  }
  return jsonRespuesta(res, dbConectada ? 200 : 503, {
    estado: dbConectada ? "ok" : "degradado",
    servicio: "Sistema de Gestión Académica API",
    version: API_VERSION,
    baseDatos: dbConectada ? "conectada (json-server)" : "desconectada",
    colecciones,
    timestamp: new Date().toISOString(),
  });
}

async function manejarAuth(req, res, urlObj, ip) {
  const ruta = urlObj.pathname;
  const metodo = req.method.toUpperCase();

  if (ruta === "/api/auth/login") {
    if (metodo !== "POST") {
      return jsonRespuesta(res, 405, { error: "Método no permitido." }, { Allow: "POST" });
    }
    const cuotaAuth = permitirAuth(ip);
    if (!cuotaAuth.permitido) {
      return jsonRespuesta(
        res,
        429,
        { error: "Demasiados intentos de inicio de sesión. Intenta más tarde." },
        { "Retry-After": String(cuotaAuth.retryAfter) }
      );
    }
    let cuerpo;
    try {
      cuerpo = await leerCuerpoJson(req);
    } catch (err) {
      return jsonRespuesta(res, err.status || 400, { error: err.message || "Solicitud inválida." });
    }
    const correo = typeof cuerpo.correo === "string" ? cuerpo.correo.trim().toLowerCase() : "";
    const password = typeof cuerpo.password === "string" ? cuerpo.password : "";
    if (!correo || !password) {
      return jsonRespuesta(res, 400, { error: "Correo y contraseña son obligatorios." });
    }
    try {
      const usuarios = await consultarApiJson("/usuarios");
      const usuario = Array.isArray(usuarios)
        ? usuarios.find((u) => !u.eliminado && String(u.correo ?? "").trim().toLowerCase() === correo)
        : null;
      if (!usuario || !verificarPassword(password, usuario.passwordHash)) {
        return jsonRespuesta(res, 401, { error: "Credenciales inválidas." });
      }
      if (usuario.estado !== true) {
        return jsonRespuesta(res, 403, { error: "La cuenta está inactiva. Contacta al administrador." });
      }
      const { token, expiraEn } = firmarJwt(usuario);
      return jsonRespuesta(res, 200, {
        token,
        tipo: "Bearer",
        expiraEn,
        usuario: sanitizarUsuario(usuario),
        permisos: obtenerPermisosDeRol(usuario.rol),
      });
    } catch {
      return texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?");
    }
  }

  if (ruta === "/api/auth/register") {
    if (metodo !== "POST") {
      return jsonRespuesta(res, 405, { error: "Método no permitido." }, { Allow: "POST" });
    }
    const cuotaAuth = permitirAuth(ip);
    if (!cuotaAuth.permitido) {
      return jsonRespuesta(
        res,
        429,
        { error: "Demasiados intentos de registro. Intenta más tarde." },
        { "Retry-After": String(cuotaAuth.retryAfter) }
      );
    }
    let cuerpo;
    try {
      cuerpo = await leerCuerpoJson(req);
    } catch (err) {
      return jsonRespuesta(res, err.status || 400, { error: err.message || "Solicitud inválida." });
    }
    const { errores, limpio } = validarDatosUsuario(cuerpo, { esCreacion: true, permitirRol: false });
    if (errores.length > 0) {
      return jsonRespuesta(res, 400, { error: errores.join(" ") });
    }
    try {
      const resultado = await encolarEscritura(async () => {
        const usuarios = await consultarApiJson("/usuarios");
        const existe = usuarios.some(
          (u) => !u.eliminado && String(u.correo ?? "").trim().toLowerCase() === limpio.correo
        );
        if (existe) return { status: 409, error: "Ya existe un usuario registrado con ese correo." };
        const creado = await peticionApiJson("/usuarios", { metodo: "POST", cuerpo: limpio });
        if (creado.status < 200 || creado.status >= 300) {
          return { status: 502, error: "No se pudo registrar el usuario en la base de datos." };
        }
        return { status: 201, usuario: creado.data };
      });
      if (resultado.status !== 201) {
        return jsonRespuesta(res, resultado.status, { error: resultado.error });
      }
      const { token, expiraEn } = firmarJwt(resultado.usuario);
      return jsonRespuesta(res, 201, {
        token,
        tipo: "Bearer",
        expiraEn,
        usuario: sanitizarUsuario(resultado.usuario),
        permisos: obtenerPermisosDeRol(resultado.usuario.rol),
      });
    } catch {
      return texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?");
    }
  }

  if (ruta === "/api/auth/me") {
    if (metodo !== "GET") {
      return jsonRespuesta(res, 405, { error: "Método no permitido." }, { Allow: "GET" });
    }
    const auth = await autenticarPeticion(req);
    if (!auth.ok) {
      return jsonRespuesta(
        res,
        auth.status,
        { error: auth.error },
        auth.status === 401 ? { "WWW-Authenticate": "Bearer" } : {}
      );
    }
    return jsonRespuesta(res, 200, {
      usuario: sanitizarUsuario(auth.usuario),
      permisos: obtenerPermisosDeRol(auth.usuario.rol),
    });
  }

  if (ruta === "/api/auth/logout") {
    if (metodo !== "POST") {
      return jsonRespuesta(res, 405, { error: "Método no permitido." }, { Allow: "POST" });
    }
    const auth = await autenticarPeticion(req);
    if (!auth.ok) {
      return jsonRespuesta(
        res,
        auth.status,
        { error: auth.error },
        auth.status === 401 ? { "WWW-Authenticate": "Bearer" } : {}
      );
    }
    revocarToken(auth.payload);
    return jsonRespuesta(res, 200, { mensaje: "Sesión cerrada correctamente." });
  }

  return jsonRespuesta(res, 404, { error: "Ruta de autenticación no encontrada." });
}

async function manejarUsuarios(req, res, urlObj, auth, id) {
  const metodo = req.method.toUpperCase();
  const permitidos = id ? ["GET", "PUT", "PATCH", "DELETE"] : ["GET", "POST"];
  if (!permitidos.includes(metodo)) {
    return jsonRespuesta(
      res,
      405,
      { error: `Método ${metodo} no permitido para esta ruta.` },
      { Allow: permitidos.join(", ") }
    );
  }
  if (!tienePermiso(auth.usuario.rol, "usuarios", metodo)) {
    return jsonRespuesta(res, 403, { error: "No tienes permisos para administrar usuarios." });
  }

  const incluirEliminados = urlObj.searchParams.get("incluirEliminados") === "1";

  try {
    if (metodo === "GET") {
      const usuarios = await consultarApiJson("/usuarios");
      if (id) {
        const encontrado = usuarios.find((u) => String(u.id) === String(id));
        if (!encontrado || (!incluirEliminados && encontrado.eliminado)) {
          return jsonRespuesta(res, 404, { error: "Usuario no encontrado." });
        }
        return jsonRespuesta(res, 200, sanitizarUsuario(encontrado));
      }
      const filtrados = incluirEliminados ? usuarios : usuarios.filter((u) => !u.eliminado);
      return jsonRespuesta(res, 200, filtrados.map(sanitizarUsuario));
    }

    if (metodo === "DELETE") {
      const resultado = await encolarEscritura(async () => {
        const usuarios = await consultarApiJson("/usuarios");
        const actual = usuarios.find((u) => !u.eliminado && String(u.id) === String(id));
        if (!actual) return { status: 404, error: "Usuario no encontrado." };
        if (String(actual.id) === String(auth.usuario.id)) {
          return { status: 409, error: "No puedes eliminar tu propia cuenta en sesión." };
        }
        if (actual.rol === "admin") {
          const adminsActivos = usuarios.filter((u) => !u.eliminado && u.estado === true && u.rol === "admin");
          if (adminsActivos.length <= 1) {
            return { status: 409, error: "Debe existir al menos un administrador activo." };
          }
        }
        const resp = await peticionApiJson(`/usuarios/${encodeURIComponent(id)}`, {
          metodo: "PATCH",
          cuerpo: { eliminado: true, eliminadoEn: new Date().toISOString(), estado: false },
        });
        return { status: resp.status, data: sanitizarUsuario(resp.data) };
      });
      if (resultado.error) return jsonRespuesta(res, resultado.status, { error: resultado.error });
      return jsonRespuesta(res, resultado.status, resultado.data);
    }

    // POST, PUT, PATCH
    let cuerpo;
    try {
      cuerpo = await leerCuerpoJson(req);
    } catch (err) {
      return jsonRespuesta(res, err.status || 400, { error: err.message || "Solicitud inválida." });
    }

    const esCreacion = metodo === "POST";
    const { errores, limpio } = validarDatosUsuario(cuerpo, { esCreacion, permitirRol: true });
    if (errores.length > 0) {
      return jsonRespuesta(res, 400, { error: errores.join(" ") });
    }
    if (!esCreacion && Object.keys(limpio).length === 0) {
      return jsonRespuesta(res, 400, { error: "No se enviaron campos válidos para actualizar." });
    }

    const resultado = await encolarEscritura(async () => {
      const usuarios = await consultarApiJson("/usuarios");
      let actual = null;
      if (!esCreacion) {
        actual = usuarios.find((u) => !u.eliminado && String(u.id) === String(id));
        if (!actual) return { status: 404, error: "Usuario no encontrado." };
      }
      if (limpio.correo) {
        const dup = usuarios.some(
          (u) => !u.eliminado && String(u.id) !== String(id ?? "") && String(u.correo ?? "").trim().toLowerCase() === limpio.correo
        );
        if (dup) return { status: 409, error: "Ya existe un usuario con ese correo." };
      }
      if (esCreacion) {
        const resp = await peticionApiJson("/usuarios", { metodo: "POST", cuerpo: limpio });
        return { status: resp.status, data: sanitizarUsuario(resp.data) };
      }
      const payloadFinal = metodo === "PUT"
        ? {
            id: actual.id,
            nombre: limpio.nombre ?? actual.nombre,
            correo: limpio.correo ?? actual.correo,
            passwordHash: limpio.passwordHash ?? actual.passwordHash,
            rol: limpio.rol ?? actual.rol,
            estado: limpio.estado ?? actual.estado,
            creadoEn: actual.creadoEn || new Date().toISOString(),
          }
        : limpio;
      const resp = await peticionApiJson(`/usuarios/${encodeURIComponent(id)}`, {
        metodo,
        cuerpo: payloadFinal,
      });
      return { status: resp.status, data: sanitizarUsuario(resp.data) };
    });

    if (resultado.error) return jsonRespuesta(res, resultado.status, { error: resultado.error });
    return jsonRespuesta(res, resultado.status, resultado.data);
  } catch {
    return texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?");
  }
}

async function manejarReporteAcademico(req, res, auth) {
  if (req.method.toUpperCase() !== "GET") {
    return jsonRespuesta(res, 405, { error: "Método no permitido." }, { Allow: "GET" });
  }
  if (!tienePermiso(auth.usuario.rol, "reportes", "GET")) {
    return jsonRespuesta(res, 403, { error: "No tienes permisos para consultar reportes." });
  }
  try {
    const [programas, aprendices, instructores, cursos, matriculas, calificaciones] = await Promise.all([
      consultarApiJson("/programas"),
      consultarApiJson("/aprendices"),
      consultarApiJson("/instructores"),
      consultarApiJson("/cursos"),
      consultarApiJson("/matriculas"),
      consultarApiJson("/calificaciones"),
    ]);

    const activos = (arr) => (Array.isArray(arr) ? arr.filter((x) => !x?.eliminado) : []);
    const pAct = activos(programas);
    const aAct = activos(aprendices);
    const iAct = activos(instructores);
    const cAct = activos(cursos);
    const mAct = activos(matriculas);
    const nAct = activos(calificaciones);

    const notas = nAct.map((x) => Number(x.nota)).filter((n) => Number.isFinite(n));
    const promedioGeneral = notas.length ? Number((notas.reduce((a, b) => a + b, 0) / notas.length).toFixed(2)) : 0;
    const aprobadas = notas.filter((n) => n >= 3.0).length;
    const tasaAprobacion = notas.length ? Number(((aprobadas / notas.length) * 100).toFixed(1)) : 0;

    const enRiesgo = nAct
      .filter((cal) => Number(cal.nota) < 3.0)
      .map((cal) => {
        const mat = mAct.find((m) => String(m.id) === String(cal.matriculaId));
        const apr = mat ? aAct.find((a) => String(a.id) === String(mat.aprendizId)) : null;
        const cur = mat ? cAct.find((c) => String(c.id) === String(mat.cursoId)) : null;
        return {
          calificacionId: cal.id,
          aprendiz: apr ? `${apr.nombres} ${apr.apellidos}` : "Desconocido",
          curso: cur ? cur.nombre : "Desconocido",
          nota: Number(cal.nota),
          observacion: cal.observacion,
          fecha: cal.fecha,
        };
      });

    const resumenCursos = cAct.map((curso) => {
      const matsCurso = mAct.filter((m) => String(m.cursoId) === String(curso.id));
      const idsMat = new Set(matsCurso.map((m) => String(m.id)));
      const calsCurso = nAct.filter((cal) => idsMat.has(String(cal.matriculaId)));
      const prom = calsCurso.length
        ? Number((calsCurso.reduce((s, x) => s + Number(x.nota), 0) / calsCurso.length).toFixed(2))
        : null;
      return {
        cursoId: curso.id,
        nombre: curso.nombre,
        matriculados: matsCurso.filter((m) => m.estado === "Matriculado").length,
        calificaciones: calsCurso.length,
        promedio: prom,
      };
    });

    return jsonRespuesta(res, 200, {
      generadoEn: new Date().toISOString(),
      solicitadoPor: { correo: auth.usuario.correo, rol: auth.usuario.rol },
      totales: {
        programas: pAct.length,
        aprendices: aAct.length,
        instructores: iAct.length,
        cursos: cAct.length,
        matriculas: mAct.length,
        calificaciones: nAct.length,
      },
      rendimiento: {
        promedioGeneral,
        tasaAprobacionPorcentaje: tasaAprobacion,
        totalAprobadas: aprobadas,
        totalEnRiesgo: enRiesgo.length,
      },
      aprendicesEnRiesgo: enRiesgo,
      resumenCursos,
    });
  } catch {
    return texto(res, 502, "El servidor de datos no responde. ¿Está corriendo json-server?");
  }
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

  // Rutas públicas: salud y autenticación
  if (urlObj.pathname === "/api/health") {
    return manejarHealth(req, res);
  }
  if (urlObj.pathname.startsWith("/api/auth/")) {
    return manejarAuth(req, res, urlObj, ip);
  }

  // A partir de aquí todas las rutas /api/* requieren autenticación JWT
  const auth = await autenticarPeticion(req);
  if (!auth.ok) {
    return jsonRespuesta(
      res,
      auth.status,
      { error: auth.error },
      auth.status === 401 ? { "WWW-Authenticate": "Bearer" } : {}
    );
  }

  if (urlObj.pathname === "/api/reportes/academico") {
    return manejarReporteAcademico(req, res, auth);
  }

  // Valida que la ruta sea exactamente /api/:coleccion o /api/:coleccion/:id (sin dobles barras)
  const coincidencia = /^\/api\/([a-z]+)(?:\/([^/]+))?$/.exec(urlObj.pathname);
  if (!coincidencia) {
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

  if (recurso === "usuarios") {
    return manejarUsuarios(req, res, urlObj, auth, id);
  }

  if (!COLECCIONES.has(recurso)) {
    return jsonRespuesta(res, 404, { error: "Recurso de API no encontrado." });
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

  // Verificación de autorización RBAC por rol
  if (!tienePermiso(auth.usuario.rol, recurso, metodo)) {
    return jsonRespuesta(res, 403, {
      error: `El rol '${auth.usuario.rol}' no tiene permiso para ejecutar ${metodo} en '${recurso}'.`,
    });
  }

  const incluirEliminados = urlObj.searchParams.get("incluirEliminados") === "1";
  if (incluirEliminados && auth.usuario.rol !== "admin") {
    return jsonRespuesta(res, 403, { error: "Solo el administrador puede consultar registros eliminados." });
  }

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
        eliminadoPor: auth.usuario.correo,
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

  // 1) Datos: /api/* -> API REST con auth JWT, RBAC y proxy a json-server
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
  console.log(`Frontend y API REST v${API_VERSION} en http://${HOST}:${PUERTO}  (json-server privado en ${API_HOST}:${API_PUERTO})`);
});
