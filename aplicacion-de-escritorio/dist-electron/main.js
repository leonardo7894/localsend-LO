import { app, BrowserWindow, ipcMain, Notification, dialog } from "electron";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import dgram from "node:dgram";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
const __dirname$1 = path.dirname(
  fileURLToPath(import.meta.url)
);
process.env.APP_ROOT = path.join(
  __dirname$1,
  ".."
);
const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];
const RENDERER_DIST = path.join(
  process.env.APP_ROOT,
  "dist"
);
process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL ? path.join(
  process.env.APP_ROOT,
  "public"
) : RENDERER_DIST;
const PUERTO_UDP = 53317;
const PUERTO_HTTP = 53318;
const NOMBRE_DE_LA_PC = `Desktop-${os.hostname()}`;
const CARPETA_DESCARGAS = path.join(
  os.homedir(),
  "Downloads",
  "LocalSend"
);
const TIEMPO_SIN_SENALES = 5e3;
const CADA_CUANTO_AVISAR = 1e3;
const TIEMPO_SIN_ACTIVIDAD = 2e4;
const CADA_CUANTO_PROGRESO = 200;
const TIEMPO_PARA_ACEPTAR = 6e4;
const DURACION_DEL_PERMISO = 2 * 60 * 1e3;
let ventana = null;
let servidorUDP = null;
let servidorHTTP = null;
let relojDeLimpieza = null;
let relojDeAviso = null;
const estadoServidores = {
  udp: false,
  tcp: false
};
if (!fs.existsSync(
  CARPETA_DESCARGAS
)) {
  fs.mkdirSync(
    CARPETA_DESCARGAS,
    {
      recursive: true
    }
  );
}
const celulares = /* @__PURE__ */ new Map();
const celularesTransfiriendo = /* @__PURE__ */ new Map();
function marcarComoVisto(ip) {
  const device = celulares.get(
    ip
  );
  if (device) {
    device.lastSeen = Date.now();
  }
}
const colaPorCelular = /* @__PURE__ */ new Map();
const permisosEntregados = /* @__PURE__ */ new Map();
async function preguntarSiAcepta(fileName, fileSize, nombreDelQueEnvia, alarmaDeCancelacion) {
  if (ventana) {
    if (ventana.isMinimized()) {
      ventana.restore();
    }
    ventana.show();
    ventana.focus();
    ventana.flashFrame(
      true
    );
  }
  try {
    new Notification({
      title: "📥 Archivo entrante",
      body: `${nombreDelQueEnvia} quiere enviarte "${fileName}"`
    }).show();
  } catch {
  }
  const cancelador = new AbortController();
  let reason = "rejected";
  const reloj = setTimeout(
    () => {
      reason = "timeout";
      cancelador.abort();
    },
    TIEMPO_PARA_ACEPTAR
  );
  const alCancelar = () => {
    reason = "cancelled";
    cancelador.abort();
  };
  alarmaDeCancelacion.addEventListener(
    "abort",
    alCancelar
  );
  const options = {
    // Ícono de pregunta
    type: "question",
    // Título de la ventanita
    title: "Archivo entrante",
    // Texto principal
    message: `${nombreDelQueEnvia} quiere enviarte un archivo`,
    // Texto chico: nombre, tamaño y dónde se va a guardar
    detail: `${fileName}
${formatearTamano(fileSize)}

Se guardará en ${CARPETA_DESCARGAS}`,
    // Botones: el 0 es Aceptar y el 1 es Rechazar
    buttons: [
      "Aceptar",
      "Rechazar"
    ],
    // Botón marcado por defecto (Enter = Aceptar)
    defaultId: 0,
    // Botón que cuenta si cierran con Esc o la X
    // (Rechazar)
    cancelId: 1,
    // Mostrar los botones como botones normales (en
    // Windows)
    noLink: true,
    // Conecta el cartel con el "botón de cancelar" para
    // cerrarlo desde el código
    signal: cancelador.signal
  };
  try {
    const { response } = ventana ? await dialog.showMessageBox(ventana, options) : await dialog.showMessageBox(options);
    if (cancelador.signal.aborted) {
      return reason;
    }
    return response === 0 ? "accepted" : "rejected";
  } finally {
    clearTimeout(
      reloj
    );
    alarmaDeCancelacion.removeEventListener(
      "abort",
      alCancelar
    );
    ventana == null ? void 0 : ventana.flashFrame(
      false
    );
  }
}
function formatearTamano(bytes) {
  if (!bytes) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024))
  );
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
const PLACA_VIRTUAL = /virtual|vmware|vbox|hyper-v|vethernet|wsl|docker|loopback|tailscale|zerotier|hamachi/i;
function obtenerPlacasDeRed() {
  const result = [];
  for (const [
    name,
    infos
  ] of Object.entries(
    os.networkInterfaces()
  )) {
    for (const info of infos ?? []) {
      if (info.family === "IPv4" && !info.internal) {
        result.push({
          name,
          address: info.address,
          netmask: info.netmask
        });
      }
    }
  }
  return result.sort(
    (a, b) => Number(PLACA_VIRTUAL.test(a.name)) - Number(PLACA_VIRTUAL.test(b.name))
  );
}
function obtenerMiIP() {
  var _a;
  return ((_a = obtenerPlacasDeRed()[0]) == null ? void 0 : _a.address) ?? "127.0.0.1";
}
function obtenerDireccionesBroadcast() {
  const addresses = /* @__PURE__ */ new Set([
    "255.255.255.255"
  ]);
  for (const iface of obtenerPlacasDeRed()) {
    const ip = iface.address.split(".").map(Number);
    const mask = iface.netmask.split(".").map(Number);
    addresses.add(
      ip.map(
        (part, i) => part | ~mask[i] & 255
      ).join(".")
    );
  }
  return [...addresses];
}
function crearReportero(direction, fileName, total, peer, initialBytes = 0) {
  const horaDeInicio = Date.now();
  celularesTransfiriendo.set(
    peer,
    (celularesTransfiriendo.get(peer) ?? 0) + 1
  );
  let yaTermino = false;
  const end = () => {
    if (yaTermino) {
      return;
    }
    yaTermino = true;
    const count = (celularesTransfiriendo.get(peer) ?? 1) - 1;
    if (count <= 0) {
      celularesTransfiriendo.delete(peer);
    } else {
      celularesTransfiriendo.set(peer, count);
    }
    marcarComoVisto(
      peer
    );
  };
  let ultimoAviso = 0;
  let bytesAnteriores = initialBytes;
  let horaAnterior = horaDeInicio;
  let speed = 0;
  let bytes = initialBytes;
  const payload = () => ({
    direction,
    fileName,
    peer,
    total,
    bytes,
    // Porcentaje: bytes / total × 100, redondeado para
    // abajo y sin pasar de 100.
    progress: total > 0 ? Math.min(100, Math.floor(bytes / total * 100)) : 0,
    // Velocidad en bytes por segundo
    speed,
    // ETA = segundos que faltan = lo que falta /
    // velocidad. null si todavía no hay velocidad.
    eta: speed > 0 && total > 0 ? Math.max(0, Math.round((total - bytes) / speed)) : null
  });
  return {
    // update(): se llama con cada pedacito (chunk) del
    // archivo.
    update(currentBytes) {
      bytes = currentBytes;
      const now = Date.now();
      if (now - ultimoAviso < CADA_CUANTO_PROGRESO) {
        return;
      }
      const velocidadDelMomento = (bytes - bytesAnteriores) * 1e3 / Math.max(1, now - horaAnterior);
      speed = speed === 0 ? velocidadDelMomento : speed * 0.7 + velocidadDelMomento * 0.3;
      bytesAnteriores = bytes;
      horaAnterior = now;
      ultimoAviso = now;
      ventana == null ? void 0 : ventana.webContents.send(
        "transfer-progress",
        payload()
      );
    },
    // complete(): la transferencia terminó bien.
    complete(finalBytes) {
      end();
      bytes = finalBytes;
      const seconds = Math.max(1e-3, (Date.now() - horaDeInicio) / 1e3);
      speed = (finalBytes - initialBytes) / seconds;
      ventana == null ? void 0 : ventana.webContents.send(
        "transfer-complete",
        {
          ...payload(),
          total: total || finalBytes,
          progress: 100,
          eta: 0,
          size: finalBytes
        }
      );
    },
    // fail(): se cortó. Avisa el motivo y en qué % quedó;
    // la barra NO se borra. canRetry = si se puede
    // reintentar.
    fail(message, canRetry) {
      end();
      ventana == null ? void 0 : ventana.webContents.send(
        "transfer-error",
        {
          ...payload(),
          speed: 0,
          eta: null,
          message,
          canRetry
        }
      );
      try {
        new Notification({
          title: "❌ Transferencia interrumpida",
          body: `${fileName}: ${message}`
        }).show();
      } catch {
      }
    }
  };
}
function borrarCelularesInactivos() {
  const now = Date.now();
  for (const [
    ip,
    device
  ] of celulares) {
    if (celularesTransfiriendo.has(
      ip
    )) {
      device.lastSeen = now;
      continue;
    }
    if (now - device.lastSeen > TIEMPO_SIN_SENALES) {
      console.log(
        "📴 Dispositivo desconectado:",
        device.alias,
        ip
      );
      celulares.delete(
        ip
      );
      ventana == null ? void 0 : ventana.webContents.send(
        "device-removed",
        device
      );
    }
  }
}
function iniciarServidorUDP() {
  if (servidorUDP) {
    return;
  }
  servidorUDP = dgram.createSocket({
    // udp4 = usamos direcciones IPv4
    type: "udp4",
    // Si cerrás y abrís la app enseguida, Windows a veces
    // sigue teniendo el puerto "ocupado". Con esto lo
    // podemos usar igual.
    reuseAddr: true
  });
  servidorUDP.on(
    "error",
    (error) => {
      console.error(
        "UDP error:",
        error
      );
    }
  );
  servidorUDP.on(
    "message",
    (msg, rinfo) => {
      try {
        const data = JSON.parse(
          msg.toString()
        );
        const myIP = obtenerMiIP();
        if (rinfo.address === myIP) {
          return;
        }
        if (data.deviceType === "mobile" && data.alias) {
          const device = {
            alias: data.alias,
            ip: rinfo.address,
            port: data.port ?? PUERTO_HTTP,
            deviceType: "mobile",
            lastSeen: Date.now()
          };
          const esNuevo = !celulares.has(
            rinfo.address
          );
          celulares.set(
            rinfo.address,
            device
          );
          ventana == null ? void 0 : ventana.webContents.send(
            "device-found",
            device
          );
          if (esNuevo) {
            enviarAviso(
              rinfo.address
            );
          }
        }
      } catch {
      }
    }
  );
  servidorUDP.bind(
    PUERTO_UDP,
    () => {
      try {
        servidorUDP == null ? void 0 : servidorUDP.setBroadcast(
          true
        );
      } catch {
      }
      console.log(
        `📡 UDP activo en ${PUERTO_UDP}`
      );
      estadoServidores.udp = true;
      ventana == null ? void 0 : ventana.webContents.send(
        "server-status",
        estadoServidores
      );
    }
  );
  relojDeAviso = setInterval(
    () => {
      for (const address of obtenerDireccionesBroadcast()) {
        enviarAviso(
          address
        );
      }
    },
    CADA_CUANTO_AVISAR
  );
}
function enviarAviso(address) {
  if (!servidorUDP) {
    return;
  }
  const beacon = Buffer.from(
    JSON.stringify({
      // Para que sepan que es LocalSend
      service: "LocalSend",
      // Nombre de la PC
      alias: NOMBRE_DE_LA_PC,
      // IP de la PC
      ip: obtenerMiIP(),
      // Puerto donde recibimos archivos (53318)
      port: PUERTO_HTTP,
      // Somos una PC
      deviceType: "desktop"
    })
  );
  try {
    servidorUDP.send(
      beacon,
      0,
      beacon.length,
      PUERTO_UDP,
      address
    );
  } catch {
  }
}
function rutaSinRepetir(filePath) {
  if (!fs.existsSync(
    filePath
  )) {
    return filePath;
  }
  const ext = path.extname(
    filePath
  );
  const base = path.basename(
    filePath,
    ext
  );
  const dir = path.dirname(
    filePath
  );
  let i = 1;
  let candidate = path.join(
    dir,
    `${base}(${i})${ext}`
  );
  while (fs.existsSync(
    candidate
  )) {
    i++;
    candidate = path.join(
      dir,
      `${base}(${i})${ext}`
    );
  }
  return candidate;
}
const TIPO_A_EXTENSION = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "video/mp4": ".mp4",
  "video/3gpp": ".3gp",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
  "video/x-matroska": ".mkv",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
  "application/pdf": ".pdf",
  "application/zip": ".zip",
  "text/plain": ".txt",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.android.package-archive": ".apk"
};
function asegurarExtension(fileName, contentType) {
  if (path.extname(
    fileName
  )) {
    return fileName;
  }
  const mime = (contentType ?? "").split(";")[0].trim().toLowerCase();
  const ext = TIPO_A_EXTENSION[mime];
  return ext ? fileName + ext : fileName;
}
function detectarExtension(filePath) {
  const header = Buffer.alloc(32);
  let read = 0;
  try {
    const fd = fs.openSync(
      filePath,
      "r"
    );
    read = fs.readSync(
      fd,
      header,
      0,
      32,
      0
    );
    fs.closeSync(
      fd
    );
  } catch {
    return "";
  }
  const h = header.subarray(0, read);
  const ascii = (start, end) => h.toString("latin1", start, end);
  if (h[0] === 255 && h[1] === 216 && h[2] === 255) return ".jpg";
  if (h[0] === 137 && ascii(1, 4) === "PNG") return ".png";
  if (ascii(0, 4) === "GIF8") return ".gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return ".webp";
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return ".heic";
    if (brand === "qt  ") return ".mov";
    if (brand.startsWith("3g")) return ".3gp";
    if (brand.startsWith("M4A")) return ".m4a";
    return ".mp4";
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return ".wav";
  if (ascii(0, 4) === "RIFF" && ascii(8, 11) === "AVI") return ".avi";
  if (h[0] === 26 && h[1] === 69 && h[2] === 223 && h[3] === 163) return ".mkv";
  if (ascii(0, 3) === "ID3" || h[0] === 255 && (h[1] & 224) === 224) return ".mp3";
  if (ascii(0, 4) === "OggS") return ".ogg";
  if (ascii(0, 4) === "%PDF") return ".pdf";
  if (h[0] === 80 && h[1] === 75 && h[2] === 3 && h[3] === 4) return ".zip";
  return "";
}
function arreglarExtension(filePath) {
  if (path.extname(
    filePath
  )) {
    return filePath;
  }
  const ext = detectarExtension(
    filePath
  );
  if (!ext) {
    return filePath;
  }
  const newPath = rutaSinRepetir(
    filePath + ext
  );
  try {
    fs.renameSync(
      filePath,
      newPath
    );
    console.log(
      "🏷️ Extensión agregada:",
      path.basename(newPath)
    );
    return newPath;
  } catch {
    return filePath;
  }
}
function arreglarDescargasViejas() {
  try {
    for (const name of fs.readdirSync(
      CARPETA_DESCARGAS
    )) {
      const fullPath = path.join(
        CARPETA_DESCARGAS,
        name
      );
      if (fs.statSync(fullPath).isFile() && fs.statSync(fullPath).size > 0) {
        arreglarExtension(
          fullPath
        );
      }
    }
  } catch (error) {
    console.error(
      "No se pudieron revisar las descargas:",
      error
    );
  }
}
function limpiarNombre(name) {
  return name.replace(
    /[<>:"/\\|?*\x00-\x1F]/g,
    "_"
  ).trim() || `archivo-${Date.now()}`;
}
function iniciarServidorHTTP() {
  if (servidorHTTP) {
    return;
  }
  servidorHTTP = http.createServer(
    (req, res) => {
      var _a, _b, _c, _d, _e;
      const ipDelCelular = ((_a = req.socket.remoteAddress) == null ? void 0 : _a.replace(
        /^::ffff:/,
        ""
      ).replace(
        /^.*:/,
        ""
      )) || "unknown";
      marcarComoVisto(
        ipDelCelular
      );
      const ipDeLaPC = ((_b = req.socket.localAddress) == null ? void 0 : _b.replace(
        /^::ffff:/,
        ""
      )) || obtenerMiIP();
      if (req.method === "GET" && req.url === "/ping") {
        res.writeHead(
          200,
          {
            "Content-Type": "application/json",
            "Cache-Control": "no-store"
          }
        );
        res.end(
          JSON.stringify({
            ok: true,
            service: "LocalSend",
            alias: NOMBRE_DE_LA_PC,
            ip: ipDeLaPC,
            port: PUERTO_HTTP
          })
        );
        return;
      }
      if (req.method === "POST" && req.url === "/register") {
        let body = "";
        req.on(
          "data",
          (chunk) => {
            body += chunk.toString();
          }
        );
        req.on(
          "end",
          () => {
            try {
              const data = JSON.parse(
                body
              );
              const device = {
                alias: data.alias || `Android-${ipDelCelular}`,
                ip: ipDelCelular,
                port: data.port ?? PUERTO_HTTP,
                deviceType: "mobile",
                lastSeen: Date.now()
              };
              const yaExistia = celulares.has(
                ipDelCelular
              );
              celulares.set(
                ipDelCelular,
                device
              );
              if (!yaExistia) {
                console.log(
                  "📱 Nuevo dispositivo:",
                  device.alias,
                  ipDelCelular
                );
              }
              ventana == null ? void 0 : ventana.webContents.send(
                "device-found",
                device
              );
              res.writeHead(
                200,
                {
                  "Content-Type": "application/json"
                }
              );
              res.end(
                JSON.stringify({
                  ok: true
                })
              );
            } catch {
              res.writeHead(
                400,
                {
                  "Content-Type": "application/json"
                }
              );
              res.end(
                JSON.stringify({
                  ok: false
                })
              );
            }
          }
        );
        return;
      }
      if (req.method === "GET" && req.url === "/devices") {
        borrarCelularesInactivos();
        const laPC = {
          alias: NOMBRE_DE_LA_PC,
          ip: ipDeLaPC,
          port: PUERTO_HTTP,
          deviceType: "desktop"
        };
        const list = [
          laPC,
          ...celulares.values()
        ].filter(
          (device) => device.ip !== ipDelCelular
        ).filter(
          (device, index, all) => all.findIndex(
            (other) => other.alias === device.alias && other.deviceType === device.deviceType
          ) === index
        );
        res.writeHead(
          200,
          {
            "Content-Type": "application/json",
            "Cache-Control": "no-store"
          }
        );
        res.end(
          JSON.stringify(
            list
          )
        );
        return;
      }
      if (req.method === "GET" && req.url === "/incoming") {
        const list = (colaPorCelular.get(
          ipDelCelular
        ) ?? []).map(
          (file) => ({
            id: file.id,
            fileName: file.fileName,
            fileSize: file.fileSize
          })
        );
        res.writeHead(
          200,
          {
            "Content-Type": "application/json"
          }
        );
        res.end(
          JSON.stringify(
            list
          )
        );
        return;
      }
      if (req.method === "GET" && ((_c = req.url) == null ? void 0 : _c.startsWith(
        "/download/"
      ))) {
        const id = decodeURIComponent(
          req.url.substring(
            "/download/".length
          )
        );
        const list = colaPorCelular.get(
          ipDelCelular
        ) ?? [];
        const index = list.findIndex(
          (file2) => file2.id === id
        );
        if (index === -1) {
          res.writeHead(
            404,
            {
              "Content-Type": "application/json"
            }
          );
          res.end(
            JSON.stringify({
              error: "Archivo no encontrado"
            })
          );
          return;
        }
        const file = list[index];
        if (!fs.existsSync(
          file.filePath
        )) {
          list.splice(
            index,
            1
          );
          res.writeHead(
            404
          );
          res.end();
          return;
        }
        const pedidoDeRango = /^bytes=(\d+)-$/.exec(
          String(
            req.headers.range ?? ""
          )
        );
        const start = pedidoDeRango ? Number(pedidoDeRango[1]) : 0;
        if (start >= file.fileSize && file.fileSize > 0) {
          res.writeHead(
            416,
            {
              "Content-Range": `bytes */${file.fileSize}`
            }
          );
          res.end();
          return;
        }
        if (start > 0) {
          console.log(
            "⏯️ Reanudando",
            file.fileName,
            "desde el byte",
            start
          );
        }
        res.writeHead(
          start > 0 ? 206 : 200,
          {
            // Tipo: "bytes cualquiera" (octet-stream)
            "Content-Type": "application/octet-stream",
            // Cuántos bytes mandamos: solo lo que falta
            "Content-Length": file.fileSize - start,
            // Si reanuda, decimos qué parte mandamos:
            // "bytes desde-hasta/total"
            ...start > 0 ? {
              "Content-Range": `bytes ${start}-${file.fileSize - 1}/${file.fileSize}`
            } : {},
            // Le avisamos al celular que esta PC sabe
            // reanudar descargas
            "Accept-Ranges": "bytes",
            // Nombre del archivo (codificado para que
            // viaje bien con acentos y espacios)
            "Content-Disposition": `attachment; filename="${encodeURIComponent(file.fileName)}"`,
            // No guardar en caché
            "Cache-Control": "no-store"
          }
        );
        const lectorDelArchivo = fs.createReadStream(
          file.filePath,
          {
            start,
            highWaterMark: 1024 * 1024
          }
        );
        const reportero = crearReportero(
          "send",
          file.fileName,
          file.fileSize,
          ipDelCelular,
          start
        );
        let bytesEnviados = start;
        let completed = false;
        let failed = false;
        const fail = (message) => {
          if (completed || failed) {
            return;
          }
          failed = true;
          console.log(
            "⚠️ Envío interrumpido:",
            file.fileName,
            message
          );
          reportero.fail(
            message,
            true
          );
          lectorDelArchivo.destroy();
        };
        res.setTimeout(
          TIEMPO_SIN_ACTIVIDAD,
          () => {
            fail(
              `Se perdió la conexión con el celular (sin actividad durante ${TIEMPO_SIN_ACTIVIDAD / 1e3} s). El celular puede reanudar desde donde quedó.`
            );
            res.destroy();
          }
        );
        lectorDelArchivo.on(
          "data",
          (chunk) => {
            bytesEnviados += chunk.length;
            reportero.update(
              bytesEnviados
            );
          }
        );
        lectorDelArchivo.on(
          "error",
          (error) => {
            console.error(
              "Error leyendo archivo:",
              error
            );
            fail(
              `No se pudo leer el archivo en la PC: ${error.message}`
            );
            res.destroy();
          }
        );
        res.on(
          "close",
          () => {
            if (!completed && !res.writableFinished) {
              fail(
                `El celular se desconectó al ${file.fileSize > 0 ? Math.floor(bytesEnviados / file.fileSize * 100) : 0}%. Puede reanudar desde ese punto.`
              );
            }
          }
        );
        res.on(
          "finish",
          () => {
            completed = true;
            reportero.complete(
              bytesEnviados
            );
          }
        );
        lectorDelArchivo.on(
          "close",
          () => {
            if (completed) {
              const current = colaPorCelular.get(
                ipDelCelular
              );
              if (current) {
                const currentIndex = current.findIndex(
                  (item) => item.id === file.id
                );
                if (currentIndex !== -1) {
                  current.splice(
                    currentIndex,
                    1
                  );
                }
              }
              try {
                new Notification({
                  title: "📤 Archivo enviado",
                  body: `${file.fileName} fue descargado por el celular.`
                }).show();
              } catch {
              }
            }
          }
        );
        lectorDelArchivo.pipe(
          res
        );
        return;
      }
      if (req.method === "POST" && req.url === "/prepare-upload") {
        let body = "";
        req.on(
          "data",
          (chunk) => {
            body += chunk.toString();
          }
        );
        req.on(
          "end",
          async () => {
            var _a2;
            let data;
            try {
              data = JSON.parse(
                body
              );
            } catch {
              res.writeHead(
                400,
                {
                  "Content-Type": "application/json"
                }
              );
              res.end(
                JSON.stringify({
                  accepted: false,
                  error: "Pedido inválido."
                })
              );
              return;
            }
            const fileName = asegurarExtension(
              limpiarNombre(
                String(
                  data.fileName || `archivo-${Date.now()}`
                )
              ),
              typeof data.mimeType === "string" ? data.mimeType : void 0
            );
            const fileSize = Number(
              data.size
            ) || 0;
            const nombreDelQueEnvia = String(
              data.alias || ((_a2 = celulares.get(ipDelCelular)) == null ? void 0 : _a2.alias) || ipDelCelular
            );
            const alarmaDeDesconexion = new AbortController();
            res.on(
              "close",
              () => {
                if (!res.writableFinished) {
                  alarmaDeDesconexion.abort();
                }
              }
            );
            console.log(
              "❓ Pidiendo aceptación:",
              fileName,
              "de",
              nombreDelQueEnvia
            );
            let respuesta;
            try {
              respuesta = await preguntarSiAcepta(
                fileName,
                fileSize,
                nombreDelQueEnvia,
                alarmaDeDesconexion.signal
              );
            } catch (error) {
              console.error(
                "Diálogo de aceptación:",
                error
              );
              respuesta = "rejected";
            }
            console.log(
              "➡️ Respuesta:",
              respuesta
            );
            if (respuesta === "cancelled") {
              return;
            }
            if (respuesta !== "accepted") {
              const reason = respuesta === "timeout" ? `Nadie respondió en la PC durante ${TIEMPO_PARA_ACEPTAR / 1e3} s, así que el envío se canceló.` : "El usuario de la PC rechazó el archivo.";
              ventana == null ? void 0 : ventana.webContents.send(
                "transfer-error",
                {
                  direction: "receive",
                  fileName,
                  peer: ipDelCelular,
                  total: fileSize,
                  bytes: 0,
                  progress: 0,
                  speed: 0,
                  eta: null,
                  message: respuesta === "timeout" ? `No respondiste a tiempo: se canceló "${fileName}".` : `Rechazaste "${fileName}". Se le avisó al celular.`,
                  canRetry: false,
                  rejected: true
                }
              );
              res.writeHead(
                403,
                {
                  "Content-Type": "application/json"
                }
              );
              res.end(
                JSON.stringify({
                  accepted: false,
                  error: reason
                })
              );
              return;
            }
            const token = randomUUID();
            permisosEntregados.set(
              token,
              {
                ip: ipDelCelular,
                fileName,
                expiresAt: Date.now() + DURACION_DEL_PERMISO
              }
            );
            res.writeHead(
              200,
              {
                "Content-Type": "application/json"
              }
            );
            res.end(
              JSON.stringify({
                accepted: true,
                token
              })
            );
          }
        );
        return;
      }
      if (req.method === "POST" && ((_d = req.url) == null ? void 0 : _d.startsWith(
        "/upload"
      ))) {
        const direccion = new URL(
          req.url,
          `http://${req.headers.host}`
        );
        const token = direccion.searchParams.get(
          "token"
        ) ?? "";
        const accepted = permisosEntregados.get(
          token
        );
        permisosEntregados.delete(
          token
        );
        if (!accepted || accepted.ip !== ipDelCelular || accepted.expiresAt < Date.now()) {
          console.log(
            "⛔ Subida sin autorización de",
            ipDelCelular
          );
          res.writeHead(
            403,
            {
              "Content-Type": "application/json",
              Connection: "close"
            }
          );
          res.end(
            JSON.stringify({
              ok: false,
              error: "La PC no autorizó este envío. Volvé a enviarlo para que aparezca el pedido de aceptación."
            })
          );
          req.resume();
          return;
        }
        const rawName = accepted.fileName;
        const fileName = asegurarExtension(
          limpiarNombre(
            rawName
          ),
          req.headers["content-type"]
        );
        const rutaFinal = rutaSinRepetir(
          path.join(
            CARPETA_DESCARGAS,
            fileName
          )
        );
        const tamanoEsperado = Number(
          req.headers["content-length"] ?? direccion.searchParams.get(
            "size"
          ) ?? 0
        );
        console.log(
          "📥 Recibiendo:",
          fileName
        );
        console.log(
          "📦 Tamaño esperado:",
          tamanoEsperado
        );
        const escritorDelArchivo = fs.createWriteStream(
          rutaFinal,
          {
            // "w" = crear el archivo para escribir
            flags: "w",
            highWaterMark: 1024 * 1024
          }
        );
        const reportero = crearReportero(
          "receive",
          fileName,
          tamanoEsperado,
          ipDelCelular
        );
        let bytesRecibidos = 0;
        let finished = false;
        let failed = false;
        const fail = (message) => {
          if (finished || failed) {
            return;
          }
          failed = true;
          console.log(
            "❌ Recepción interrumpida:",
            fileName,
            message
          );
          reportero.fail(
            message,
            false
          );
          req.unpipe(
            escritorDelArchivo
          );
          escritorDelArchivo.destroy();
          fs.unlink(
            rutaFinal,
            () => {
            }
          );
        };
        req.setTimeout(
          TIEMPO_SIN_ACTIVIDAD,
          () => {
            fail(
              `No llegaron datos durante ${TIEMPO_SIN_ACTIVIDAD / 1e3} s: se perdió la conexión con el celular. Hay que reiniciar el envío desde el celular.`
            );
            req.destroy();
          }
        );
        req.on(
          "data",
          (chunk) => {
            bytesRecibidos += chunk.length;
            reportero.update(
              bytesRecibidos
            );
          }
        );
        req.on(
          "close",
          () => {
            if (!req.complete) {
              const percent = tamanoEsperado > 0 ? Math.floor(bytesRecibidos / tamanoEsperado * 100) : 0;
              fail(
                `La conexión con el celular se cortó al ${percent}%. Hay que reiniciar el envío desde el celular.`
              );
            }
          }
        );
        req.on(
          "error",
          (error) => {
            console.error(
              "❌ Error request:",
              error
            );
          }
        );
        escritorDelArchivo.on(
          "error",
          (error) => {
            if (failed) {
              return;
            }
            console.error(
              "❌ Error escribiendo:",
              error
            );
            const reason = error.code === "ENOSPC" ? "No hay espacio suficiente en el disco de la PC." : `No se pudo guardar el archivo en la PC (${error.message}).`;
            fail(
              reason
            );
            req.unpipe(
              escritorDelArchivo
            );
            req.resume();
            try {
              if (!res.headersSent) {
                res.writeHead(
                  500,
                  {
                    "Content-Type": "application/json"
                  }
                );
                res.end(
                  JSON.stringify({
                    ok: false,
                    error: reason
                  })
                );
              }
            } catch {
            }
          }
        );
        escritorDelArchivo.on(
          "finish",
          () => {
            if (finished || failed) {
              return;
            }
            finished = true;
            const tamanoReal = fs.statSync(
              rutaFinal
            ).size;
            if (tamanoEsperado > 0 && tamanoReal !== tamanoEsperado) {
              console.error(
                "❌ Tamaño incorrecto:",
                tamanoReal,
                tamanoEsperado
              );
              try {
                fs.unlinkSync(
                  rutaFinal
                );
              } catch {
              }
              reportero.fail(
                `El archivo llegó incompleto (${tamanoReal} de ${tamanoEsperado} bytes). Se descartó; hay que reiniciar el envío.`,
                false
              );
              res.writeHead(
                400,
                {
                  "Content-Type": "application/json"
                }
              );
              res.end(
                JSON.stringify({
                  ok: false,
                  error: "El tamaño del archivo recibido no coincide.",
                  received: tamanoReal,
                  expected: tamanoEsperado
                })
              );
              return;
            }
            const rutaGuardada = arreglarExtension(
              rutaFinal
            );
            const nombreGuardado = path.basename(
              rutaGuardada
            );
            console.log(
              "✅ Archivo recibido:",
              rutaGuardada
            );
            console.log(
              "📦 Bytes:",
              tamanoReal
            );
            reportero.complete(
              tamanoReal
            );
            try {
              new Notification({
                title: "📦 Archivo recibido",
                body: `${nombreGuardado} guardado en ${CARPETA_DESCARGAS}`
              }).show();
            } catch {
            }
            res.writeHead(
              200,
              {
                "Content-Type": "application/json"
              }
            );
            res.end(
              JSON.stringify({
                ok: true,
                fileName: nombreGuardado,
                size: tamanoReal,
                path: rutaGuardada
              })
            );
          }
        );
        req.pipe(
          escritorDelArchivo
        );
        return;
      }
      if (req.method === "POST" && ((_e = req.url) == null ? void 0 : _e.startsWith(
        "/discard/"
      ))) {
        const direccionDescarte = new URL(
          req.url,
          `http://${req.headers.host}`
        );
        const id = decodeURIComponent(
          direccionDescarte.pathname.substring(
            "/discard/".length
          )
        );
        const rejected = direccionDescarte.searchParams.get(
          "reason"
        ) === "rejected";
        const list = colaPorCelular.get(
          ipDelCelular
        ) ?? [];
        const index = list.findIndex(
          (file) => file.id === id
        );
        if (index !== -1) {
          const [file] = list.splice(
            index,
            1
          );
          ventana == null ? void 0 : ventana.webContents.send(
            "transfer-error",
            {
              direction: "send",
              fileName: file.fileName,
              peer: ipDelCelular,
              total: file.fileSize,
              bytes: 0,
              progress: 0,
              speed: 0,
              eta: null,
              message: rejected ? "El celular rechazó el archivo." : "El celular descartó el archivo después del error. Si querés, volvé a enviarlo.",
              canRetry: false,
              rejected
            }
          );
          if (rejected) {
            try {
              new Notification({
                title: "🚫 Archivo rechazado",
                body: `El celular rechazó "${file.fileName}".`
              }).show();
            } catch {
            }
          }
        }
        res.writeHead(
          200,
          {
            "Content-Type": "application/json"
          }
        );
        res.end(
          JSON.stringify({
            ok: true
          })
        );
        return;
      }
      res.writeHead(
        200,
        {
          "Content-Type": "text/plain"
        }
      );
      res.end(
        "LocalSend TCP Node Active"
      );
    }
  );
  servidorHTTP.on(
    "error",
    (error) => {
      console.error(
        "HTTP server error:",
        error
      );
    }
  );
  servidorHTTP.requestTimeout = 0;
  servidorHTTP.timeout = 0;
  servidorHTTP.headersTimeout = 6e4;
  servidorHTTP.keepAliveTimeout = 5e3;
  servidorHTTP.listen(
    PUERTO_HTTP,
    "0.0.0.0",
    () => {
      console.log(
        `🌐 HTTP activo en 0.0.0.0:${PUERTO_HTTP}`
      );
      console.log(
        `📁 Descargas: ${CARPETA_DESCARGAS}`
      );
      estadoServidores.tcp = true;
      ventana == null ? void 0 : ventana.webContents.send(
        "server-status",
        estadoServidores
      );
    }
  );
}
function configurarIPC() {
  if (ipcMain.listenerCount(
    "get-device-info"
  ) === 0) {
    ipcMain.handle(
      "get-device-info",
      () => ({
        alias: NOMBRE_DE_LA_PC,
        ip: obtenerMiIP(),
        downloadDir: CARPETA_DESCARGAS
      })
    );
  }
  if (ipcMain.listenerCount(
    "send-file"
  ) === 0) {
    ipcMain.handle(
      "send-file",
      async (_event, {
        filePath,
        targetIP
      }) => {
        try {
          if (!filePath || !targetIP) {
            return {
              ok: false,
              error: "Faltan datos"
            };
          }
          if (!fs.existsSync(
            filePath
          )) {
            return {
              ok: false,
              error: "El archivo no existe"
            };
          }
          const stats = fs.statSync(
            filePath
          );
          if (!stats.isFile()) {
            return {
              ok: false,
              error: "La ruta no es un archivo"
            };
          }
          const fileName = path.basename(
            filePath
          );
          const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
          const list = colaPorCelular.get(
            targetIP
          ) ?? [];
          list.push({
            id,
            filePath,
            fileName,
            fileSize: stats.size
          });
          colaPorCelular.set(
            targetIP,
            list
          );
          console.log(
            "📤 Archivo puesto en cola:",
            fileName,
            "→",
            targetIP
          );
          ventana == null ? void 0 : ventana.webContents.send(
            "transfer-queued",
            {
              fileName,
              targetIP,
              fileSize: stats.size
            }
          );
          return {
            ok: true
          };
        } catch (error) {
          console.error(
            "send-file:",
            error
          );
          return {
            ok: false,
            error: "Error interno"
          };
        }
      }
    );
  }
}
function crearVentana() {
  ventana = new BrowserWindow({
    // Ancho inicial (en píxeles)
    width: 960,
    // Alto inicial
    height: 820,
    // Ancho mínimo
    minWidth: 520,
    // Alto mínimo
    minHeight: 600,
    // Título
    title: "LocalSend",
    // Oculta el menú "File / Edit / View" (en inglés)
    autoHideMenuBar: true,
    // SEGURIDAD: si alguien lograra meter código
    // malicioso en la pantalla, no podría tocar tus
    // archivos.
    webPreferences: {
      // Archivo "puente" que le da a React solo las
      // funciones que necesita
      preload: path.join(
        __dirname$1,
        "preload.mjs"
      ),
      // React y Electron viven separados
      contextIsolation: true,
      // React NO puede usar Node (ni el disco ni la red)
      nodeIntegration: false
    }
  });
  if (VITE_DEV_SERVER_URL) {
    ventana.loadURL(
      VITE_DEV_SERVER_URL
    );
  } else {
    ventana.loadFile(
      path.join(
        RENDERER_DIST,
        "index.html"
      )
    );
  }
  ventana.webContents.on(
    "did-finish-load",
    () => {
      ventana == null ? void 0 : ventana.webContents.send(
        "server-status",
        {
          ...estadoServidores,
          ip: obtenerMiIP(),
          port: PUERTO_HTTP,
          alias: NOMBRE_DE_LA_PC
        }
      );
    }
  );
}
app.whenReady().then(
  () => {
    configurarIPC();
    arreglarDescargasViejas();
    crearVentana();
    iniciarServidorUDP();
    iniciarServidorHTTP();
    relojDeLimpieza = setInterval(
      borrarCelularesInactivos,
      1e3
    );
    app.on(
      "activate",
      () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          crearVentana();
        }
      }
    );
  }
);
app.on(
  "window-all-closed",
  () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  }
);
app.on(
  "before-quit",
  () => {
    if (relojDeAviso) {
      clearInterval(
        relojDeAviso
      );
    }
    if (relojDeLimpieza) {
      clearInterval(
        relojDeLimpieza
      );
    }
    try {
      servidorUDP == null ? void 0 : servidorUDP.close();
    } catch {
    }
    try {
      servidorHTTP == null ? void 0 : servidorHTTP.close();
    } catch {
    }
  }
);
export {
  RENDERER_DIST,
  VITE_DEV_SERVER_URL
};
