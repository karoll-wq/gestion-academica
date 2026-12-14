/**
 * Suite de pruebas de integración del Backend (Sprint 2).
 * Levanta temporalmente json-server (puerto 3099) y proxy.js (puerto 8099),
 * ejecuta pruebas reales de Salud, Autenticación JWT, RBAC, CRUD, Validaciones,
 * Integridad Referencial, Soft Delete y Reportes, y restaura message.json al finalizar.
 *
 * Uso: node frontend/pruebas-backend.js [--json ruta-salida.json]
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const RAIZ = path.resolve(__dirname, "..");
const DB_PATH = path.join(RAIZ, "servidor", "message.json");
const JSON_SERVER_BIN = path.join(RAIZ, "servidor", "node_modules", "json-server", "lib", "bin.js");
const PROXY_PATH = path.join(RAIZ, "frontend", "proxy.js");

const API_PORT = 3099;
const PROXY_PORT = 8099;

function esperar(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function httpReq({ metodo = "GET", ruta, token = null, cuerpo = null, cuerpoCrudo = null }) {
  return new Promise((resolve, reject) => {
    const payload = cuerpoCrudo !== null ? cuerpoCrudo : cuerpo !== null ? JSON.stringify(cuerpo) : null;
    const headers = { accept: "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (payload !== null) {
      headers["content-type"] = "application/json; charset=utf-8";
      headers["content-length"] = Buffer.byteLength(payload);
    }
    const inicio = Date.now();
    const req = http.request(
      { host: "127.0.0.1", port: PROXY_PORT, path: ruta, method: metodo, headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const ms = Date.now() - inicio;
          const texto = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = texto ? JSON.parse(texto) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, json, texto, ms });
        });
      }
    );
    req.on("error", reject);
    if (payload !== null) req.end(payload);
    else req.end();
  });
}

async function esperarServidorListo(maxIntentos = 30) {
  for (let i = 0; i < maxIntentos; i++) {
    try {
      const r = await httpReq({ ruta: "/api/health" });
      if (r.status === 200 && r.json?.estado === "ok") return true;
    } catch {}
    await esperar(250);
  }
  throw new Error("Los servidores de prueba no respondieron a tiempo.");
}

async function ejecutar() {
  const respaldoDb = fs.readFileSync(DB_PATH, "utf8");
  const jsonOutIdx = process.argv.indexOf("--json");
  const jsonOutPath = jsonOutIdx !== -1 ? process.argv[jsonOutIdx + 1] : null;

  const procDb = spawn(process.execPath, [JSON_SERVER_BIN, DB_PATH, "--port", String(API_PORT)], {
    cwd: path.join(RAIZ, "servidor"),
    stdio: "ignore",
  });
  const procProxy = spawn(process.execPath, [PROXY_PATH], {
    cwd: path.join(RAIZ, "frontend"),
    env: { ...process.env, PORT: String(PROXY_PORT), API_PORT: String(API_PORT), HOST: "127.0.0.1" },
    stdio: "ignore",
  });

  const resultados = [];
  let fallas = 0;

  async function probar(categoria, nombre, fn) {
    const t0 = Date.now();
    try {
      const detalle = await fn();
      const ms = Date.now() - t0;
      resultados.push({ categoria, nombre, estado: "PASS", ms, detalle: detalle || "OK" });
      console.log(`  [PASS] (${ms} ms) [${categoria}] ${nombre}`);
    } catch (err) {
      const ms = Date.now() - t0;
      fallas += 1;
      resultados.push({ categoria, nombre, estado: "FAIL", ms, detalle: err.message });
      console.error(`  [FAIL] (${ms} ms) [${categoria}] ${nombre} -> ${err.message}`);
    }
  }

  function assert(cond, msg) {
    if (!cond) throw new Error(msg);
  }

  try {
    await esperarServidorListo();
    console.log("=== Suite de Pruebas Automatizadas Backend — Sprint 2 ===\n");

    let tokenAdmin = null;
    let tokenInstructor = null;
    let tokenAprendiz = null;
    let tokenNuevoAprendiz = null;
    let idProgramaCreado = null;
    let idCursoCreado = null;

    // 1. Salud y protección inicial
    await probar("Salud", "GET /api/health responde 200 y BD conectada", async () => {
      const r = await httpReq({ ruta: "/api/health" });
      assert(r.status === 200, `Esperado 200, obtenido ${r.status}`);
      assert(r.json?.estado === "ok" && r.json?.colecciones === 7, "Estado o conteo de colecciones incorrecto");
      return `v${r.json.version}, ${r.json.colecciones} colecciones`;
    });

    await probar("Auth", "GET /api/programas sin token devuelve 401 + WWW-Authenticate", async () => {
      const r = await httpReq({ ruta: "/api/programas" });
      assert(r.status === 401, `Esperado 401, obtenido ${r.status}`);
      assert(r.headers["www-authenticate"] === "Bearer", "Falta cabecera WWW-Authenticate: Bearer");
      return "HTTP 401";
    });

    await probar("Auth", "Token JWT manipulado es rechazado con 401", async () => {
      const r = await httpReq({ ruta: "/api/programas", token: "eyJhbGciOiJIUzI1NiJ9.eyJyb2wiOiJhZG1pbiJ9.firma_falsa" });
      assert(r.status === 401, `Esperado 401, obtenido ${r.status}`);
      return "Firma inválida rechazada";
    });

    await probar("Auth", "Login con contraseña errónea devuelve 401", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/auth/login",
        cuerpo: { correo: "admin@sena.edu.co", password: "Incorrecta999" },
      });
      assert(r.status === 401, `Esperado 401, obtenido ${r.status}`);
      return "Credenciales inválidas rechazadas";
    });

    // 2. Autenticación por roles
    await probar("Auth", "Login Admin genera JWT HS256 sin exponer passwordHash", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/auth/login",
        cuerpo: { correo: "admin@sena.edu.co", password: "Admin123!" },
      });
      assert(r.status === 200, `Esperado 200, obtenido ${r.status}`);
      assert(r.json?.token && r.json.token.split(".").length === 3, "JWT inválido");
      assert(r.json?.usuario?.rol === "admin", "Rol incorrecto");
      assert(!("passwordHash" in r.json.usuario), "Se filtró passwordHash");
      tokenAdmin = r.json.token;
      return `rol=${r.json.usuario.rol}`;
    });

    await probar("Auth", "Login Instructor genera JWT válido", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/auth/login",
        cuerpo: { correo: "carlos.ramirez@example.com", password: "Instructor123!" },
      });
      assert(r.status === 200 && r.json?.usuario?.rol === "instructor", `Falló login instructor (${r.status})`);
      tokenInstructor = r.json.token;
      return `rol=${r.json.usuario.rol}`;
    });

    await probar("Auth", "Login Aprendiz genera JWT válido", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/auth/login",
        cuerpo: { correo: "juan.perez@example.com", password: "Aprendiz123!" },
      });
      assert(r.status === 200 && r.json?.usuario?.rol === "aprendiz", `Falló login aprendiz (${r.status})`);
      tokenAprendiz = r.json.token;
      return `rol=${r.json.usuario.rol}`;
    });

    await probar("Auth", "GET /api/auth/me devuelve perfil y matriz de permisos", async () => {
      const r = await httpReq({ ruta: "/api/auth/me", token: tokenAdmin });
      assert(r.status === 200 && r.json?.usuario?.correo === "admin@sena.edu.co", "Perfil incorrecto");
      assert(Array.isArray(r.json?.permisos?.usuarios), "Faltan permisos");
      return `usuario=${r.json.usuario.correo}`;
    });

    await probar("Auth", "POST /api/auth/register crea usuario con rol forzado 'aprendiz' (anti-escalación)", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/auth/register",
        cuerpo: {
          nombre: "Laura Sofia Test",
          correo: "laura.test@example.com",
          password: "Password2026",
          rol: "admin", // intento malicioso de escalación
        },
      });
      assert(r.status === 201, `Esperado 201, obtenido ${r.status}`);
      assert(r.json?.usuario?.rol === "aprendiz", `Rol no bloqueado: ${r.json?.usuario?.rol}`);
      assert(!("passwordHash" in r.json.usuario), "Se filtró passwordHash");
      tokenNuevoAprendiz = r.json.token;
      return "rol forzado a aprendiz";
    });

    await probar("Auth", "POST /api/auth/register rechaza correo duplicado con 409", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/auth/register",
        cuerpo: { nombre: "Otra Persona", correo: "laura.test@example.com", password: "Password2026" },
      });
      assert(r.status === 409, `Esperado 409, obtenido ${r.status}`);
      return "HTTP 409 Conflict";
    });

    await probar("Auth", "POST /api/auth/logout revoca el token inmediatamente", async () => {
      const rOut = await httpReq({ metodo: "POST", ruta: "/api/auth/logout", token: tokenNuevoAprendiz });
      assert(rOut.status === 200, `Esperado 200 en logout, obtenido ${rOut.status}`);
      const rMe = await httpReq({ ruta: "/api/auth/me", token: tokenNuevoAprendiz });
      assert(rMe.status === 401, `Token revocado aún aceptado (${rMe.status})`);
      return "Token revocado -> 401";
    });

    // 3. RBAC (Autorización por rol)
    await probar("RBAC", "Aprendiz puede leer GET /api/cursos (200)", async () => {
      const r = await httpReq({ ruta: "/api/cursos", token: tokenAprendiz });
      assert(r.status === 200 && Array.isArray(r.json), `Esperado 200 array, obtenido ${r.status}`);
      return `${r.json.length} cursos leídos`;
    });

    await probar("RBAC", "Aprendiz NO puede crear POST /api/cursos (403)", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/cursos",
        token: tokenAprendiz,
        cuerpo: { nombre: "Curso Prohibido", descripcion: "Intento sin permiso", horas: 40, programaId: 1, instructorId: 1, estado: "Disponible" },
      });
      assert(r.status === 403, `Esperado 403, obtenido ${r.status}`);
      return "HTTP 403 Forbidden";
    });

    await probar("RBAC", "Aprendiz NO puede listar GET /api/usuarios (403)", async () => {
      const r = await httpReq({ ruta: "/api/usuarios", token: tokenAprendiz });
      assert(r.status === 403, `Esperado 403, obtenido ${r.status}`);
      return "HTTP 403 Forbidden";
    });

    await probar("RBAC", "Instructor NO puede crear POST /api/programas (403)", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/programas",
        token: tokenInstructor,
        cuerpo: { nombre: "Programa No Permitido", codigo: "NOP-1", nivel: "Técnico", duracion: 12, estado: true },
      });
      assert(r.status === 403, `Esperado 403, obtenido ${r.status}`);
      return "HTTP 403 Forbidden";
    });

    await probar("RBAC", "Instructor SÍ puede crear POST /api/cursos (201) pero NO eliminar (403)", async () => {
      const rPost = await httpReq({
        metodo: "POST",
        ruta: "/api/cursos",
        token: tokenInstructor,
        cuerpo: {
          nombre: "Arquitectura API REST",
          descripcion: "Diseño e implementación de servicios REST seguros",
          horas: 60,
          programaId: 1,
          instructorId: 1,
          estado: "Disponible",
        },
      });
      assert(rPost.status === 201, `Esperado 201, obtenido ${rPost.status}`);
      idCursoCreado = rPost.json.id;

      const rDel = await httpReq({
        metodo: "DELETE",
        ruta: `/api/cursos/${encodeURIComponent(idCursoCreado)}`,
        token: tokenInstructor,
      });
      assert(rDel.status === 403, `Esperado 403 en DELETE por instructor, obtenido ${rDel.status}`);
      return `POST 201 (id=${idCursoCreado}), DELETE 403`;
    });

    await probar("RBAC", "Admin lista GET /api/usuarios sin exponer passwordHash y bloquea auto-eliminación", async () => {
      const rList = await httpReq({ ruta: "/api/usuarios", token: tokenAdmin });
      assert(rList.status === 200 && Array.isArray(rList.json), `Esperado 200, obtenido ${rList.status}`);
      assert(rList.json.every((u) => !("passwordHash" in u)), "Se filtró passwordHash en listado");
      const rSelf = await httpReq({ metodo: "DELETE", ruta: "/api/usuarios/1", token: tokenAdmin });
      assert(rSelf.status === 409, `Esperado 409 en auto-eliminación, obtenido ${rSelf.status}`);
      return `${rList.json.length} usuarios sanitizados, auto-DELETE 409`;
    });

    // 4. CRUD completo + Validaciones + Integridad Referencial + Soft Delete
    await probar("CRUD", "POST /api/programas crea registro válido y filtra Mass Assignment (201)", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/programas",
        token: tokenAdmin,
        cuerpo: {
          nombre: "Ciencia de Datos Aplicada",
          codigo: "cda-2026",
          nivel: "Tecnólogo",
          duracion: 24,
          estado: true,
          campoInyectado: "hack",
        },
      });
      assert(r.status === 201, `Esperado 201, obtenido ${r.status}: ${r.texto}`);
      assert(r.json.codigo === "CDA-2026", "Código no normalizado a mayúsculas");
      assert(!("campoInyectado" in r.json), "No se bloqueó Mass Assignment");
      idProgramaCreado = r.json.id;
      return `id=${idProgramaCreado}, codigo=${r.json.codigo}`;
    });

    await probar("Validación", "POST /api/programas con código duplicado devuelve 409 Conflict", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/programas",
        token: tokenAdmin,
        cuerpo: { nombre: "Otro Programa", codigo: "CDA-2026", nivel: "Técnico", duracion: 12, estado: true },
      });
      assert(r.status === 409, `Esperado 409, obtenido ${r.status}`);
      return "Unicidad atómica 409";
    });

    await probar("CRUD", "GET /api/programas/:id y PUT/PATCH actualizan correctamente (200)", async () => {
      const rGet = await httpReq({ ruta: `/api/programas/${encodeURIComponent(idProgramaCreado)}`, token: tokenAdmin });
      assert(rGet.status === 200 && rGet.json.codigo === "CDA-2026", "Falló GET por ID");

      const rPatch = await httpReq({
        metodo: "PATCH",
        ruta: `/api/programas/${encodeURIComponent(idProgramaCreado)}`,
        token: tokenAdmin,
        cuerpo: { duracion: 26 },
      });
      assert(rPatch.status === 200 && rPatch.json.duracion === 26, `Falló PATCH (${rPatch.status})`);

      const rPut = await httpReq({
        metodo: "PUT",
        ruta: `/api/programas/${encodeURIComponent(idProgramaCreado)}`,
        token: tokenAdmin,
        cuerpo: { nombre: "Ciencia de Datos Avanzada", codigo: "CDA-2026", nivel: "Tecnólogo", duracion: 28, estado: true },
      });
      assert(rPut.status === 200 && rPut.json.duracion === 28, `Falló PUT (${rPut.status})`);
      return "GET 200, PATCH 200, PUT 200";
    });

    await probar("Integridad", "DELETE /api/programas/1 con dependencias activas devuelve 409 Conflict", async () => {
      const r = await httpReq({ metodo: "DELETE", ruta: "/api/programas/1", token: tokenAdmin });
      assert(r.status === 409, `Esperado 409, obtenido ${r.status}`);
      return "Bloqueado por integridad referencial";
    });

    await probar("SoftDelete", "DELETE /api/programas/:id marca eliminado=true y oculta del GET estándar", async () => {
      const rDel = await httpReq({
        metodo: "DELETE",
        ruta: `/api/programas/${encodeURIComponent(idProgramaCreado)}`,
        token: tokenAdmin,
      });
      assert(rDel.status === 200 && rDel.json.eliminado === true, `Falló soft delete (${rDel.status})`);
      assert(rDel.json.eliminadoPor === "admin@sena.edu.co", "Falta auditoría eliminadoPor");

      const rGet = await httpReq({ ruta: `/api/programas/${encodeURIComponent(idProgramaCreado)}`, token: tokenAdmin });
      assert(rGet.status === 404, `Esperado 404 tras soft delete, obtenido ${rGet.status}`);

      const rAdminAll = await httpReq({ ruta: "/api/programas?incluirEliminados=1", token: tokenAdmin });
      assert(rAdminAll.status === 200 && rAdminAll.json.some((p) => p.id === idProgramaCreado && p.eliminado === true), "No aparece con incluirEliminados=1");

      const rInstAll = await httpReq({ ruta: "/api/programas?incluirEliminados=1", token: tokenInstructor });
      assert(rInstAll.status === 403, `Instructor pudo ver eliminados (${rInstAll.status})`);
      return "Soft delete + trazabilidad + 404 oculto";
    });

    await probar("Validación", "POST /api/calificaciones con instructor registra nota válida (201) y rechaza nota > 5 (400)", async () => {
      const rBad = await httpReq({
        metodo: "POST",
        ruta: "/api/calificaciones",
        token: tokenInstructor,
        cuerpo: { matriculaId: 1, nota: 5.5, fecha: "2026-11-20", observacion: "Nota fuera de rango" },
      });
      assert(rBad.status === 400, `Esperado 400 para nota 5.5, obtenido ${rBad.status}`);

      const rOk = await httpReq({
        metodo: "POST",
        ruta: "/api/calificaciones",
        token: tokenInstructor,
        cuerpo: { matriculaId: 1, nota: 4.2, fecha: "2026-11-20", observacion: "Entrega completa de API REST" },
      });
      assert(rOk.status === 201 && rOk.json.nota === 4.2, `Esperado 201, obtenido ${rOk.status}`);
      return `Rechazo 400 + Registro 201 (id=${rOk.json.id})`;
    });

    await probar("Integridad", "DELETE /api/calificaciones/1 está bloqueado con 405 incluso para Admin", async () => {
      const r = await httpReq({ metodo: "DELETE", ruta: "/api/calificaciones/1", token: tokenAdmin });
      assert(r.status === 405, `Esperado 405, obtenido ${r.status}`);
      return "Historial académico protegido (405)";
    });

    await probar("Validación", "JSON malformado en POST devuelve 400 Bad Request (no 500)", async () => {
      const r = await httpReq({
        metodo: "POST",
        ruta: "/api/programas",
        token: tokenAdmin,
        cuerpoCrudo: "{nombre: sin_comillas",
      });
      assert(r.status === 400, `Esperado 400, obtenido ${r.status}`);
      return "HTTP 400 Bad Request";
    });

    // 5. Reportes académicos
    await probar("Reportes", "GET /api/reportes/academico devuelve métricas reales y aprendices en riesgo", async () => {
      const r = await httpReq({ ruta: "/api/reportes/academico", token: tokenAdmin });
      assert(r.status === 200, `Esperado 200, obtenido ${r.status}`);
      assert(typeof r.json?.rendimiento?.promedioGeneral === "number", "Falta promedioGeneral");
      assert(Array.isArray(r.json?.aprendicesEnRiesgo) && r.json.aprendicesEnRiesgo.length >= 1, "Debe detectar nota 2.5 en riesgo");
      assert(Array.isArray(r.json?.resumenCursos), "Falta resumenCursos");
      return `promedio=${r.json.rendimiento.promedioGeneral}, aprobacion=${r.json.rendimiento.tasaAprobacionPorcentaje}%, riesgo=${r.json.rendimiento.totalEnRiesgo}`;
    });

    const resumen = {
      fechaEjecucion: new Date().toISOString(),
      entorno: { node: process.version, proxyPort: PROXY_PORT, apiPort: API_PORT },
      total: resultados.length,
      aprobadas: resultados.length - fallas,
      fallidas: fallas,
      tasaExitoPorcentaje: Number((((resultados.length - fallas) / resultados.length) * 100).toFixed(1)),
      pruebas: resultados,
    };

    console.log(`\nResultado final: ${resumen.aprobadas}/${resumen.total} pruebas aprobadas (${resumen.tasaExitoPorcentaje}%).`);

    if (jsonOutPath) {
      fs.mkdirSync(path.dirname(jsonOutPath), { recursive: true });
      fs.writeFileSync(jsonOutPath, JSON.stringify(resumen, null, 2), "utf8");
      console.log(`Evidencia JSON guardada en: ${jsonOutPath}`);
    }

    process.exitCode = fallas > 0 ? 1 : 0;
  } finally {
    procProxy.kill();
    procDb.kill();
    await esperar(250);
    fs.writeFileSync(DB_PATH, respaldoDb, "utf8");
  }
}

ejecutar().catch((err) => {
  console.error("Error fatal ejecutando pruebas:", err);
  process.exit(1);
});
