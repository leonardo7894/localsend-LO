"use strict";
const electron = require("electron");
electron.contextBridge.exposeInMainWorld(
  "electronAPI",
  {
    // ========================================================
    // INFORMACIÓN DE LA PC
    // ========================================================
    // Pide el nombre, la IP y la carpeta de descargas de la
    // PC.
    getDeviceInfo: () => electron.ipcRenderer.invoke(
      "get-device-info"
    ),
    // ========================================================
    // RUTA REAL DE UN ARCHIVO ARRASTRADO
    // ========================================================
    //
    // React no tiene acceso a "fs" ni a rutas del disco
    // (contextIsolation). webUtils solo existe acá, en el
    // preload, así que exponemos únicamente esta función.
    getFilePath: (file) => electron.webUtils.getPathForFile(
      file
    ),
    // ========================================================
    // PC → MOBILE
    // ========================================================
    // Pide mandar el archivo (por su ruta en el disco) al
    // celular con esa IP. main lo pone en la cola de ese
    // celular.
    sendFile: (filePath, targetIP, targetPort) => electron.ipcRenderer.invoke(
      "send-file",
      {
        filePath,
        targetIP,
        targetPort
      }
    ),
    // ========================================================
    // DISPOSITIVO ENCONTRADO
    // ========================================================
    // Avisa cuando aparece un celular nuevo (o uno que
    // volvió).
    onDeviceFound: (callback) => {
      electron.ipcRenderer.on(
        "device-found",
        (_event, device) => {
          callback(
            device
          );
        }
      );
    },
    // ========================================================
    // DISPOSITIVO ELIMINADO
    // ========================================================
    // Avisa cuando un celular pasó 5 s sin señales y se
    // sacó de la lista.
    onDeviceRemoved: (callback) => {
      electron.ipcRenderer.on(
        "device-removed",
        (_event, device) => {
          callback(
            device
          );
        }
      );
    },
    // ========================================================
    // ESTADO SERVIDOR
    // ========================================================
    // Avisa si los servidores UDP y HTTP ya arrancaron
    // (para el LED verde).
    onServerStatus: (callback) => {
      electron.ipcRenderer.on(
        "server-status",
        (_event, status) => {
          callback(
            status
          );
        }
      );
    },
    // ========================================================
    // PROGRESO PC → MOBILE
    // ========================================================
    // Progreso de un envío (canal viejo, lo dejamos por
    // compatibilidad).
    onSendProgress: (callback) => {
      electron.ipcRenderer.on(
        "send-progress",
        (_event, data) => {
          callback(
            data
          );
        }
      );
    },
    // ========================================================
    // PROGRESO MOBILE → PC
    // ========================================================
    // Progreso en los dos sentidos: %, bytes, velocidad
    // (MB/s) y tiempo restante.
    onTransferProgress: (callback) => {
      electron.ipcRenderer.on(
        "transfer-progress",
        (_event, data) => {
          callback(
            data
          );
        }
      );
    },
    // ========================================================
    // TRANSFERENCIA TERMINADA
    // ========================================================
    // La transferencia terminó bien.
    onTransferComplete: (callback) => {
      electron.ipcRenderer.on(
        "transfer-complete",
        (_event, data) => {
          callback(
            data
          );
        }
      );
    },
    // ========================================================
    // TRANSFERENCIA INTERRUMPIDA
    // ========================================================
    // La transferencia se cortó o fue rechazada: trae el
    // motivo y en qué % quedó.
    onTransferError: (callback) => {
      electron.ipcRenderer.on(
        "transfer-error",
        (_event, data) => {
          callback(
            data
          );
        }
      );
    },
    // ========================================================
    // ARCHIVO PUESTO EN COLA
    // ========================================================
    // El archivo quedó en la cola, esperando que el celular
    // lo pida.
    onTransferQueued: (callback) => {
      electron.ipcRenderer.on(
        "transfer-queued",
        (_event, data) => {
          callback(
            data
          );
        }
      );
    },
    // ========================================================
    // LIMPIAR LISTENERS
    // ========================================================
    // Deja de escuchar un canal (React lo usa al cerrarse
    // la pantalla para no escuchar dos veces lo mismo).
    // Solo se permiten los canales de esta lista, así React
    // no puede apagar canales internos de Electron.
    removeAllListeners: (channel) => {
      const allowedChannels = [
        "device-found",
        "device-removed",
        "server-status",
        "send-progress",
        "transfer-progress",
        "transfer-complete",
        "transfer-queued",
        "transfer-error"
      ];
      if (allowedChannels.includes(
        channel
      )) {
        electron.ipcRenderer.removeAllListeners(
          channel
        );
      }
    }
  }
);
