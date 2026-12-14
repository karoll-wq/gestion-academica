/**
 * Módulo de autenticación (JWT HS256 + scrypt) y autorización por roles (RBAC)
 * sin dependencias externas (usa el módulo nativo `crypto` de Node.js).
 */
const crypto = require("crypto");

const JWT_SECRET = process.env.JWT_SECRET || "ga-sena-sprint2-dev-secret-cambiar-en-prod";
const JWT_EXPIRACION_SEG = Number(process.env.JWT_EXPIRACION_SEG) || 8 * 60 * 60; // 8 horas

const ROLES_VALIDOS = new Set(["admin", "instructor", "aprendiz"]);
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RE_NOMBRE_USUARIO = /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+(?:[ '’\-][A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)*$/u;

// Matriz de permisos por rol y recurso
const PERMISOS_RBAC = {
  admin: {
    programas: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    aprendices: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    instructores: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    cursos: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    matriculas: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    calificaciones: ["GET", "POST", "PUT", "PATCH"], // DELETE bloqueado por regla de historial académico
    usuarios: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    reportes: ["GET"],
  },
  instructor: {
    programas: ["GET"],
    aprendices: ["GET"],
    instructores: ["GET"],
    cursos: ["GET", "POST", "PUT", "PATCH"],
    matriculas: ["GET", "POST", "PUT", "PATCH"],
    calificaciones: ["GET", "POST", "PUT", "PATCH"],
    usuarios: [],
    reportes: ["GET"],
  },
  aprendiz: {
    programas: ["GET"],
    aprendices: ["GET"],
    instructores: ["GET"],
    cursos: ["GET"],
    matriculas: ["GET"],
    calificaciones: ["GET"],
    usuarios: [],
    reportes: ["GET"],
  },
};

// Lista en memoria de tokens revocados (logout) -> Map<jti, expTimestampSeg>
const tokensRevocados = new Map();

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlDecode(str) {
  const norm = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  return Buffer.from(norm + pad, "base64").toString("utf8");
}

function hashearPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

function verificarPassword(password, storedHash) {
  if (typeof password !== "string" || typeof storedHash !== "string") return false;
  const partes = storedHash.split("$");
  if (partes.length !== 3 || partes[0] !== "scrypt") return false;
  const [, salt, hashHex] = partes;
  try {
    const hashEsperado = Buffer.from(hashHex, "hex");
    const hashCalculado = crypto.scryptSync(password, salt, hashEsperado.length);
    if (hashEsperado.length !== hashCalculado.length) return false;
    return crypto.timingSafeEqual(hashEsperado, hashCalculado);
  } catch {
    return false;
  }
}

function firmarJwt(usuario) {
  const ahoraSeg = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT" };
  const payload = {
    sub: String(usuario.id),
    correo: usuario.correo,
    nombre: usuario.nombre,
    rol: usuario.rol,
    iat: ahoraSeg,
    exp: ahoraSeg + JWT_EXPIRACION_SEG,
    jti: crypto.randomUUID(),
  };
  const h64 = base64UrlEncode(JSON.stringify(header));
  const p64 = base64UrlEncode(JSON.stringify(payload));
  const firma = crypto
    .createHmac("sha256", JWT_SECRET)
    .update(`${h64}.${p64}`)
    .digest();
  const s64 = base64UrlEncode(firma);
  return {
    token: `${h64}.${p64}.${s64}`,
    expiraEn: JWT_EXPIRACION_SEG,
    payload,
  };
}

function limpiarTokensRevocados() {
  const ahoraSeg = Math.floor(Date.now() / 1000);
  for (const [jti, exp] of tokensRevocados) {
    if (ahoraSeg >= exp) tokensRevocados.delete(jti);
  }
}

function revocarToken(payload) {
  if (!payload?.jti) return;
  limpiarTokensRevocados();
  tokensRevocados.set(payload.jti, payload.exp || Math.floor(Date.now() / 1000) + JWT_EXPIRACION_SEG);
}

function verificarJwt(token) {
  if (typeof token !== "string") return { ok: false, error: "Token de autenticación requerido." };
  const partes = token.trim().split(".");
  if (partes.length !== 3) return { ok: false, error: "Formato de token JWT inválido." };
  const [h64, p64, s64] = partes;
  try {
    const firmaEsperada = base64UrlEncode(
      crypto.createHmac("sha256", JWT_SECRET).update(`${h64}.${p64}`).digest()
    );
    const bufRecibida = Buffer.from(s64, "utf8");
    const bufEsperada = Buffer.from(firmaEsperada, "utf8");
    if (bufRecibida.length !== bufEsperada.length || !crypto.timingSafeEqual(bufRecibida, bufEsperada)) {
      return { ok: false, error: "Firma del token inválida." };
    }
    const header = JSON.parse(base64UrlDecode(h64));
    if (header.alg !== "HS256" || header.typ !== "JWT") {
      return { ok: false, error: "Encabezado JWT no soportado." };
    }
    const payload = JSON.parse(base64UrlDecode(p64));
    const ahoraSeg = Math.floor(Date.now() / 1000);
    if (!payload.exp || ahoraSeg >= payload.exp) {
      return { ok: false, error: "El token ha expirado. Inicia sesión nuevamente." };
    }
    if (payload.jti && tokensRevocados.has(payload.jti)) {
      return { ok: false, error: "La sesión fue cerrada. Inicia sesión nuevamente." };
    }
    if (!ROLES_VALIDOS.has(payload.rol)) {
      return { ok: false, error: "Rol del token inválido." };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, error: "Token JWT malformado." };
  }
}

function extraerBearerToken(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match ? match[1].trim() : null;
}

function sanitizarUsuario(u) {
  if (!u || typeof u !== "object") return u;
  const copia = { ...u };
  delete copia.passwordHash;
  delete copia.password;
  return copia;
}

function tienePermiso(rol, recurso, metodo) {
  const mapa = PERMISOS_RBAC[rol];
  if (!mapa) return false;
  const metodos = mapa[recurso];
  if (!Array.isArray(metodos)) return false;
  return metodos.includes(String(metodo).toUpperCase());
}

function obtenerPermisosDeRol(rol) {
  return PERMISOS_RBAC[rol] || {};
}

function validarPasswordFuerte(password) {
  if (typeof password !== "string" || password.length < 8 || password.length > 72) {
    return "La contraseña debe tener entre 8 y 72 caracteres.";
  }
  if (!/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/.test(password) || !/\d/.test(password)) {
    return "La contraseña debe incluir al menos una letra y un número.";
  }
  return null;
}

function validarDatosUsuario(cuerpo, { esCreacion = true, permitirRol = false } = {}) {
  const errores = [];
  const limpio = {};

  if (esCreacion || "nombre" in cuerpo) {
    const nombre = typeof cuerpo.nombre === "string" ? cuerpo.nombre.replace(/\s+/g, " ").trim() : "";
    if (nombre.length < 3 || nombre.length > 80 || !RE_NOMBRE_USUARIO.test(nombre)) {
      errores.push("Nombre inválido (3-80 caracteres, solo letras y espacios).");
    } else {
      limpio.nombre = nombre;
    }
  }

  if (esCreacion || "correo" in cuerpo) {
    const correo = typeof cuerpo.correo === "string" ? cuerpo.correo.trim().toLowerCase() : "";
    if (correo.length < 6 || correo.length > 100 || !RE_EMAIL.test(correo)) {
      errores.push("Correo inválido (6-100 caracteres).");
    } else {
      limpio.correo = correo;
    }
  }

  if (esCreacion || ("password" in cuerpo && cuerpo.password !== "")) {
    const errPass = validarPasswordFuerte(cuerpo.password);
    if (errPass) {
      errores.push(errPass);
    } else {
      limpio.passwordHash = hashearPassword(cuerpo.password);
    }
  }

  if (permitirRol && (esCreacion || "rol" in cuerpo)) {
    if (!ROLES_VALIDOS.has(cuerpo.rol)) {
      errores.push("Rol inválido (debe ser admin, instructor o aprendiz).");
    } else {
      limpio.rol = cuerpo.rol;
    }
  } else if (esCreacion) {
    limpio.rol = "aprendiz";
  }

  if (esCreacion) {
    limpio.estado = typeof cuerpo.estado === "boolean" ? cuerpo.estado : true;
    limpio.creadoEn = new Date().toISOString();
  } else if ("estado" in cuerpo) {
    if (typeof cuerpo.estado !== "boolean") {
      errores.push("Estado debe ser booleano.");
    } else {
      limpio.estado = cuerpo.estado;
    }
  }

  return { errores, limpio };
}

module.exports = {
  ROLES_VALIDOS,
  PERMISOS_RBAC,
  JWT_EXPIRACION_SEG,
  hashearPassword,
  verificarPassword,
  firmarJwt,
  verificarJwt,
  revocarToken,
  extraerBearerToken,
  sanitizarUsuario,
  tienePermiso,
  obtenerPermisosDeRol,
  validarDatosUsuario,
};
