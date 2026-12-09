const { randomUUID } = require('node:crypto');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, shell } = require('electron');

const policy = require('#electron/policy');
const { createFolderWorkspaces } = require('#electron/folder-workspaces');
const { shortcutCommand } = require('#electron/shortcuts');

app.setName('JFLAP Lite');
if (process.platform === 'win32') app.setAppUserModelId('org.jflap.lite');
const hasLock = app.requestSingleInstanceLock();
if (!hasLock) app.quit();

let mainWindow = null;
let rendererReady = false;
let initialFiles = [];
let documentState = {
   name: '',
   dirty: false,
   dirtyCount: 0,
   autoSaveOnBlur: false,
   clearWorkspaceOnExit: false,
};
let closePrompt = false;
let pendingClose = false;
let closeApproved = false;
let workspaceWrite = Promise.resolve();
const selectedPaths = new Map();
let recentWrite = Promise.resolve();
/** @type {ReturnType<typeof createFolderWorkspaces> | undefined} */
let folderWorkspaces;
async function replaceStoredFile(temporary, destination) {
   for (let attempt = 0; ; attempt++) {
      try {
         await fs.rename(temporary, destination);
         return;
      } catch (error) {
         if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
         await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
      }
   }
}
async function saveMachineFile(destination, content) {
   const temporary = path.join(
      path.dirname(destination),
      `.${path.basename(destination)}.${randomUUID()}.tmp`
   );
   try {
      await fs.writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
      await replaceStoredFile(temporary, destination);
   } catch (error) {
      await fs.unlink(temporary).catch(() => {});
      throw error;
   }
}
const recentFile = () => path.join(app.getPath('userData'), 'recent-files.json');
/**
 * Checks the stored shape of a recent-file record.
 * @param {unknown} value - Candidate record to validate.
 * @returns {value is {path: string, openedAt?: unknown}} Whether the record has a valid path.
 */
function isRecentFileEntry(value) {
   return (
      typeof value === 'object' &&
      value !== null &&
      'path' in value &&
      typeof value.path === 'string'
   );
}
/**
 * Reads and validates the recent-file history.
 * Takes no input.
 * @returns {Promise<Array<{path: string, name: string, openedAt?: string}>>} Valid recent files.
 */
async function readRecentFiles() {
   try {
      const parsed = /** @type {unknown} */ (JSON.parse(await fs.readFile(recentFile(), 'utf8')));
      if (!Array.isArray(parsed)) return [];
      const entries = /** @type {unknown[]} */ (parsed);
      /** @type {Array<{path: string, name: string, openedAt?: string}>} */
      const recent = [];
      for (const entry of entries) {
         if (
            !isRecentFileEntry(entry) ||
            !path.isAbsolute(entry.path) ||
            !/\.(jff|xml)$/i.test(entry.path)
         ) {
            continue;
         }
         const openedAt =
            'openedAt' in entry &&
            typeof entry.openedAt === 'string' &&
            Number.isFinite(Date.parse(entry.openedAt))
               ? entry.openedAt
               : undefined;
         recent.push({
            path: entry.path,
            name: path.basename(entry.path),
            ...(openedAt ? { openedAt } : {}),
         });
      }
      return recent;
   } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return [];
      throw error;
   }
}
function isMissingPathError(error) {
   return error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
}
async function writeRecentFiles(entries) {
   await fs.mkdir(app.getPath('userData'), { recursive: true });
   await fs.writeFile(`${recentFile()}.tmp`, JSON.stringify(entries), 'utf8');
   await replaceStoredFile(`${recentFile()}.tmp`, recentFile());
}
/**
 * Reads the declared machine kind from a recent file's XML header.
 * @param {string} file - Absolute path of the recent machine file.
 * @returns {Promise<'fa' | 'turing' | undefined>} The declared kind, or undefined when unavailable.
 */
async function readRecentMachineKind(file) {
   try {
      const source = await fs.open(file, 'r');
      try {
         const buffer = Buffer.alloc(64 * 1024);
         const { bytesRead } = await source.read(buffer, 0, buffer.length, 0);
         const header = buffer
            .subarray(0, bytesRead)
            .toString('utf8')
            .replace(/<!--[\s\S]*?(?:-->|$)/g, '');
         const kind = /<type>\s*(fa|turing)\s*<\/type>/.exec(header)?.[1];
         return kind === 'fa' || kind === 'turing' ? kind : undefined;
      } finally {
         await source.close();
      }
   } catch (error) {
      if (
         error instanceof Error &&
         'code' in error &&
         typeof error.code === 'string' &&
         ['EACCES', 'EISDIR', 'ENOENT', 'ENOTDIR', 'EPERM'].includes(error.code)
      )
         return undefined;
      throw error;
   }
}
/**
 * Lists existing recent files with their declared machine kinds.
 * Takes no input.
 * @returns {Promise<Array<{path: string, name: string, openedAt?: string, kind?: 'fa' | 'turing'}>>} Recent file metadata.
 */
function pruneRecentFiles() {
   recentWrite = recentWrite
      .catch(() => {})
      .then(async () => {
         const previous = await readRecentFiles();
         /** @type {Array<{path: string, name: string, openedAt?: string, kind?: 'fa' | 'turing'}>} */
         const entries = [];
         for (const entry of previous) {
            try {
               const stat = await fs.stat(entry.path);
               if (stat.isFile()) entries.push(entry);
            } catch (error) {
               if (!isMissingPathError(error)) throw error;
            }
         }
         const recent = entries.slice(0, 12);
         if (recent.length !== previous.length) await writeRecentFiles(recent);
         for (const entry of recent) {
            const kind = await readRecentMachineKind(entry.path);
            if (kind) entry.kind = kind;
         }
         return recent;
      });
   return recentWrite;
}
/**
 * Records a machine file without blocking the document operation on a history failure.
 * @param {string} file - Absolute path of the opened or saved file.
 * @param {boolean} [opened] - Whether this operation opened the file.
 * @returns {Promise<boolean>} Whether the history entry was stored.
 */
function rememberFile(file, opened = false) {
   if (!/\.(jff|xml)$/i.test(file)) return Promise.resolve(false);
   recentWrite = recentWrite
      .catch(() => {})
      .then(async () => {
         const previous = await readRecentFiles();
         const previousEntry = previous.find(
            (entry) => policy.canonicalKey(entry.path) === policy.canonicalKey(file)
         );
         const openedAt = opened ? new Date().toISOString() : previousEntry?.openedAt;
         const entries = [
            {
               path: file,
               name: path.basename(file),
               ...(openedAt ? { openedAt } : {}),
            },
            ...previous.filter(
               (entry) => policy.canonicalKey(entry.path) !== policy.canonicalKey(file)
            ),
         ].slice(0, 12);
         await writeRecentFiles(entries);
      });
   return recentWrite.then(
      () => true,
      () => false
   );
}
function removeRecentFile(file) {
   if (typeof file !== 'string' || !path.isAbsolute(file))
      throw new Error('La ruta del archivo reciente no es válida.');
   const key = policy.canonicalKey(file);
   recentWrite = recentWrite
      .catch(() => {})
      .then(async () => {
         const previous = await readRecentFiles();
         const entries = previous.filter((entry) => policy.canonicalKey(entry.path) !== key);
         if (entries.length !== previous.length) await writeRecentFiles(entries);
      });
   return recentWrite;
}
/**
 * Replaces a recent-file path while preserving its position and open date.
 * @param {string} previousPath - Current path recorded in recent files.
 * @param {string} nextPath - New path to record.
 * @returns {Promise<boolean>} Whether the recent-file history was updated.
 */
function replaceRecentFilePath(previousPath, nextPath) {
   const update = async () => {
      const previous = await readRecentFiles();
      const previousKey = policy.canonicalKey(previousPath);
      const nextKey = policy.canonicalKey(nextPath);
      const previousEntry = previous.find(
         (entry) => policy.canonicalKey(entry.path) === previousKey
      );
      const entries = [
         {
            path: nextPath,
            name: path.basename(nextPath),
            ...(previousEntry?.openedAt ? { openedAt: previousEntry.openedAt } : {}),
         },
         ...previous.filter((entry) => {
            const key = policy.canonicalKey(entry.path);
            return key !== previousKey && key !== nextKey;
         }),
      ].slice(0, 12);
      await writeRecentFiles(entries);
   };
   recentWrite = recentWrite.then(update, update);
   return recentWrite.then(
      () => true,
      () => false
   );
}
const cliServer = process.argv.find((argument) => argument.startsWith('--dev-server='))?.slice(13);
const developmentUrl = !app.isPackaged
   ? policy.devServer(process.env.JFLAP_DEV_SERVER_URL || cliServer)
   : null;
const productionUrl = pathToFileURL(path.join(__dirname, '../dist/index.html')).href;

function command(name) {
   if (mainWindow && !mainWindow.isDestroyed())
      mainWindow.webContents.send('desktop:command', name);
}

function assertSender(event) {
   if (
      !mainWindow ||
      event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame
   ) {
      throw new Error('Solicitud de una ventana no autorizada.');
   }
   const current = event.senderFrame.url;
   if (
      developmentUrl
         ? new URL(current).origin !== new URL(developmentUrl).origin
         : !policy.sameApplicationFile(current, productionUrl)
   ) {
      throw new Error('Origen de aplicación no autorizado.');
   }
}

/**
 * Returns the path to the persisted workspace snapshot.
 * Takes no input.
 * @returns {string} Workspace file path.
 */
function workspaceFile() {
   return path.join(app.getPath('userData'), 'workspace.json');
}

/**
 * Stores a workspace snapshot using a temporary file.
 * @param {string} content - Serialized workspace snapshot.
 * @returns {Promise<void>} Resolves after the snapshot is stored.
 */
async function persistWorkspace(content) {
   await fs.mkdir(app.getPath('userData'), { recursive: true });
   const destination = workspaceFile();
   await fs.writeFile(`${destination}.tmp`, content, 'utf8');
   await replaceStoredFile(`${destination}.tmp`, destination);
}

/**
 * Writes a validated workspace snapshot atomically.
 * @param {string} content - Serialized workspace snapshot.
 * @returns {Promise<void>} Resolves after the snapshot is stored.
 */
function writeWorkspace(content) {
   policy.text(content);
   JSON.parse(content);
   const persist = () => persistWorkspace(content);
   const write = workspaceWrite.then(persist, persist);
   workspaceWrite = write;
   return write;
}

/**
 * Clears restored documents while preserving the workspace settings.
 * Takes no input.
 * @returns {Promise<void>} Resolves after the empty workspace is stored.
 */
async function clearWorkspaceDocuments() {
   await workspaceWrite;
   let content;
   try {
      content = await fs.readFile(workspaceFile(), 'utf8');
   } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
   }
   policy.text(content);
   const stored = JSON.parse(content);
   if (!stored || typeof stored !== 'object' || Array.isArray(stored))
      throw new Error('El espacio guardado no es válido.');
   await writeWorkspace(JSON.stringify({ ...stored, activeId: '', documents: [] }));
}

function handle(channel, listener) {
   ipcMain.handle(channel, async (event, ...args) => {
      assertSender(event);
      return listener(...args);
   });
}

/**
 * Reveals an authorized JFLAP machine in the native file manager.
 * @param {unknown} candidate - Candidate absolute path supplied by the renderer.
 * @returns {Promise<boolean>} Whether the file was found and revealed.
 */
async function showFileInFolder(candidate) {
   if (!(await authorizeSavePath(candidate))) return false;
   const file = selectedPaths.get(policy.canonicalKey(candidate));
   if (!file) return false;
   try {
      const real = await fs.realpath(file);
      if (!(await fs.stat(real)).isFile() || !/\.(jff|xml)$/i.test(real)) return false;
      shell.showItemInFolder(real);
      return true;
   } catch (error) {
      if (isMissingPathError(error)) return false;
      throw error;
   }
}

/**
 * Renames an authorized machine file and saves the updated machine contents.
 * @param {{path?: unknown, name?: unknown, content?: unknown}} request - Requested file update.
 * @param request.path - Current authorized file path.
 * @param request.name - Requested document name.
 * @param request.content - Serialized machine contents to save.
 * @returns {Promise<{status: 'renamed', path: string, name: string} | {status: 'exists' | 'invalid-name' | 'unavailable'}>} Rename outcome and destination.
 */
async function renameMachineFile(request) {
   const content = policy.text(request?.content);
   if (!content.trim()) throw new Error('No se puede guardar una máquina vacía.');
   if (typeof request?.path !== 'string' || typeof request.name !== 'string')
      return { status: 'unavailable' };
   if (!(await authorizeSavePath(request.path))) return { status: 'unavailable' };
   const source = selectedPaths.get(policy.canonicalKey(request.path));
   if (!source) return { status: 'unavailable' };
   const realSource = await fs.realpath(source);
   const sourceStat = await fs.stat(realSource);
   const extension = path.extname(realSource);
   if (!sourceStat.isFile() || !/\.(?:jff|xml)$/i.test(extension)) return { status: 'unavailable' };
   const name = policy
      .text(request.name, 1000)
      .trim()
      .replace(/\.(?:jff|xml)$/i, '');
   if (!name || /[. ]$/.test(name) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name))
      return { status: 'invalid-name' };
   const kind = extension.toLowerCase() === '.xml' ? 'xml' : 'jff';
   const destinationName = policy.filename(`${name}${extension}`, kind);
   const destinationBase = destinationName.slice(0, -extension.length);
   if (destinationBase !== name) return { status: 'invalid-name' };
   const destination = path.join(path.dirname(realSource), destinationName);
   const sourceKey = policy.canonicalKey(realSource);
   const destinationKey = policy.canonicalKey(destination);
   if (sourceKey === destinationKey) {
      await saveMachineFile(realSource, content);
      if (realSource !== destination) {
         await fs.rename(realSource, destination);
         selectedPaths.set(destinationKey, destination);
         void replaceRecentFilePath(realSource, destination);
      }
      return { status: 'renamed', path: destination, name: destinationBase };
   }
   try {
      await fs.lstat(destination);
      return { status: 'exists' };
   } catch (error) {
      if (!isMissingPathError(error)) throw error;
   }
   const temporary = path.join(path.dirname(realSource), `.${destinationName}.${randomUUID()}.tmp`);
   let destinationCreated = false;
   try {
      await fs.writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
      await fs.link(temporary, destination);
      destinationCreated = true;
      await fs.unlink(temporary);
      await fs.unlink(realSource);
   } catch (error) {
      const cleanup = await Promise.allSettled([
         removeFileIfPresent(temporary),
         ...(destinationCreated ? [removeFileIfPresent(destination)] : []),
      ]);
      if (cleanup.some((result) => result.status === 'rejected'))
         throw new Error('No se pudo completar el cambio de nombre de forma segura.', {
            cause: error,
         });
      if (error?.code === 'EEXIST') return { status: 'exists' };
      throw error;
   }
   selectedPaths.delete(sourceKey);
   selectedPaths.set(destinationKey, destination);
   void replaceRecentFilePath(realSource, destination);
   return { status: 'renamed', path: destination, name: destinationBase };
}

/**
 * Removes a temporary file when it exists.
 * @param {string} file - Temporary file path.
 * @returns {Promise<void>} No value.
 */
async function removeFileIfPresent(file) {
   try {
      await fs.unlink(file);
   } catch (error) {
      if (!isMissingPathError(error)) throw error;
   }
}

/**
 * Reads selected machine files and records their opening time.
 * @param {string[]} files - Candidate absolute file paths.
 * @returns {Promise<Array<{path: string, name: string, content: string}>>} Opened machine files.
 */
async function readSelected(files) {
   const opened = [];
   for (const candidate of files) {
      const real = await fs.realpath(candidate);
      const stat = await fs.stat(real);
      if (!stat.isFile() || stat.size > policy.MAX_DOCUMENT_BYTES)
         throw new Error('Selecciona un archivo de hasta 32 MB.');
      const content = await fs.readFile(real, 'utf8');
      selectedPaths.set(policy.canonicalKey(real), real);
      opened.push({ path: real, name: path.basename(real), content });
      await rememberFile(real, true);
   }
   return opened;
}

/**
 * Reads dropped JFLAP files after validating their native paths.
 * @param {string[]} candidates - Absolute paths to dropped .jff or .xml files.
 * @returns {Promise<Array<{path: string, name: string, content: string}>>} Opened machine files.
 */
async function readDroppedFiles(candidates) {
   if (
      !Array.isArray(candidates) ||
      candidates.some(
         (candidate) =>
            typeof candidate !== 'string' ||
            !path.isAbsolute(candidate) ||
            !/\.(?:jff|xml)$/i.test(candidate)
      )
   ) {
      throw new Error('Selecciona archivos JFLAP válidos para abrirlos.');
   }
   return readSelected(candidates);
}

/**
 * Restores save access for a file previously opened by the application.
 * @param {unknown} candidate - Candidate path stored in the workspace.
 * @returns {Promise<boolean>} Whether the path belongs to a recent machine file.
 */
async function authorizeSavePath(candidate) {
   if (
      typeof candidate !== 'string' ||
      !path.isAbsolute(candidate) ||
      !/\.(jff|xml)$/i.test(candidate)
   ) {
      return false;
   }
   const key = policy.canonicalKey(candidate);
   if (selectedPaths.has(key)) return true;
   const recent = await pruneRecentFiles();
   const entry = recent.find((item) => policy.canonicalKey(item.path) === key);
   if (!entry) return false;
   try {
      const real = await fs.realpath(entry.path);
      if (!(await fs.stat(real)).isFile()) return false;
      selectedPaths.set(policy.canonicalKey(real), real);
      return true;
   } catch (error) {
      if (isMissingPathError(error)) {
         await removeRecentFile(entry.path);
         return false;
      }
      throw error;
   }
}

async function receiveFiles(arguments_) {
   const files = arguments_
      .filter(
         (value) =>
            typeof value === 'string' && /\.(jff|xml)$/i.test(value) && !value.startsWith('--')
      )
      .map((value) => path.resolve(value));
   if (!files.length) return;
   try {
      const opened = await readSelected(files);
      if (rendererReady && mainWindow && !mainWindow.isDestroyed())
         mainWindow.webContents.send('desktop:open-files', opened);
      else initialFiles.push(...opened);
   } catch (error) {
      if (mainWindow)
         await dialog.showMessageBox(mainWindow, {
            type: 'error',
            title: 'No se pudo abrir el archivo',
            message: error.message,
         });
   }
}

/**
 * Requests a save destination using the active folder for machine files.
 * @param {string} name - Suggested file name.
 * @param {string} kind - Supported output format.
 * @returns {Promise<string | null>} Destination or cancellation.
 */
async function chooseSave(name, kind) {
   const folder =
      kind === 'jff' || kind === 'xml' ? await folderWorkspaces?.defaultDirectory() : undefined;
   const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Guardar archivo',
      defaultPath: folder
         ? path.join(folder, policy.filename(name, kind))
         : policy.filename(name, kind),
      filters: [policy.format(kind)],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
   });
   return result.canceled ? null : result.filePath;
}

async function exportBuffer(data, name, kind) {
   const file = await chooseSave(name, kind);
   if (!file) return { canceled: true };
   await fs.writeFile(file, data);
   return { path: file, canceled: false };
}

async function createPrintWindow(svg, name) {
   const html = policy.printDocument(svg, name);
   const printWindow = new BrowserWindow({
      show: false,
      parent: mainWindow,
      autoHideMenuBar: true,
      webPreferences: {
         contextIsolation: true,
         nodeIntegration: false,
         sandbox: true,
         javascript: false,
         webSecurity: true,
         partition: 'jflap-print',
      },
   });
   printWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
   printWindow.webContents.on('will-navigate', (event) => event.preventDefault());
   printWindow.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false)
   );
   printWindow.webContents.session.webRequest.onBeforeRequest((details, callback) =>
      callback({ cancel: !details.url.startsWith('data:') })
   );
   try {
      await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      return printWindow;
   } catch (error) {
      printWindow.destroy();
      throw error;
   }
}

/** Registers native IPC operations without inputs. @returns {void} No value. */
function registerBridge() {
   folderWorkspaces = createFolderWorkspaces({
      storagePath: path.join(app.getPath('userData'), 'folder-workspaces.json'),
      /** Opens the folder picker without inputs. @returns {Promise<string | null>} Selected folder or cancellation. */
      chooseDirectory: async () => {
         const result = await dialog.showOpenDialog(mainWindow, {
            title: 'Elegir carpeta del espacio de trabajo',
            properties: ['openDirectory', 'createDirectory'],
         });
         return result.canceled ? null : (result.filePaths[0] ?? null);
      },
      openFiles: readSelected,
   });
   handle('desktop:folder-workspaces', folderWorkspaces.getState);
   handle('desktop:create-folder-workspace', folderWorkspaces.create);
   handle('desktop:select-folder-workspace', folderWorkspaces.select);
   handle('desktop:remove-folder-workspace', folderWorkspaces.remove);
   handle('desktop:list-folder-workspace-files', folderWorkspaces.listFiles);
   handle('desktop:open-folder-workspace-file', folderWorkspaces.openFile);
   handle('desktop:recent-files', async () => {
      return pruneRecentFiles();
   });
   handle('desktop:remove-recent-file', async (file) => {
      await removeRecentFile(file);
      return pruneRecentFiles();
   });
   handle('desktop:open-recent-file', async (file) => {
      const entries = await pruneRecentFiles();
      const entry = entries.find(
         (item) =>
            typeof file === 'string' && policy.canonicalKey(item.path) === policy.canonicalKey(file)
      );
      if (!entry) {
         if (typeof file === 'string' && path.isAbsolute(file)) {
            try {
               if (!(await fs.stat(file)).isFile()) return null;
            } catch (error) {
               if (isMissingPathError(error)) return null;
               throw error;
            }
         }
         throw new Error('El archivo no está en Recientes. Utiliza Abrir archivo.');
      }
      try {
         return (await readSelected([entry.path]))[0];
      } catch (error) {
         if (!isMissingPathError(error)) throw error;
         await removeRecentFile(entry.path);
         return null;
      }
   });
   handle('desktop:authorize-save-path', authorizeSavePath);
   handle('desktop:show-file-in-folder', showFileInFolder);
   handle('desktop:rename-machine-file', renameMachineFile);
   handle('desktop:open-files', async (options = {}) => {
      const kind = options?.kind === 'text' ? 'text' : 'machine';
      const result = await dialog.showOpenDialog(mainWindow, {
         title: kind === 'machine' ? 'Abrir máquina JFLAP' : 'Abrir entradas o resultados',
         filters:
            kind === 'machine'
               ? [{ name: 'Máquinas JFLAP', extensions: ['jff', 'xml'] }]
               : [{ name: 'Texto y tablas', extensions: ['txt', 'tsv'] }],
         properties: ['openFile', ...(options?.multiple === false ? [] : ['multiSelections'])],
      });
      return result.canceled ? [] : readSelected(result.filePaths);
   });
   handle('desktop:read-dropped-files', readDroppedFiles);
   handle('desktop:save-file', async (request) => {
      const content = policy.text(request?.content);
      const kind = request?.kind || 'jff';
      policy.format(kind);
      if ((kind === 'jff' || kind === 'xml') && !content.trim())
         throw new Error('No se puede guardar un archivo de máquina vacío.');
      let file;
      if (request?.path) {
         if (typeof request.path !== 'string') throw new Error('Ruta de guardado no válida.');
         file = selectedPaths.get(policy.canonicalKey(request.path));
         if (!file) file = await chooseSave(request?.name, kind);
      } else file = await chooseSave(request?.name, kind);
      if (!file) return { canceled: true };
      if (kind === 'jff' || kind === 'xml') await saveMachineFile(file, content);
      else await fs.writeFile(file, content, 'utf8');
      const real = await fs.realpath(file);
      selectedPaths.set(policy.canonicalKey(real), real);
      if (kind === 'jff' || kind === 'xml') await rememberFile(real);
      return { path: real, canceled: false };
   });
   handle('desktop:export-file', (request) =>
      exportBuffer(policy.bytes(request?.data), request?.name, request?.kind)
   );
   handle('desktop:print', async (svg, name) => {
      const printWindow = await createPrintWindow(svg, name);
      try {
         return await new Promise((resolve) =>
            printWindow.webContents.print(
               { silent: false, printBackground: true, landscape: true },
               (success, error) => resolve({ success, ...(error ? { error } : {}) })
            )
         );
      } finally {
         printWindow.destroy();
      }
   });
   handle('desktop:initial-files', () => {
      rendererReady = true;
      const files = initialFiles;
      initialFiles = [];
      return files;
   });
   /**
    * Updates the native window status from the renderer workspace.
    * @param {{name?: unknown, dirty?: unknown, dirtyCount?: unknown, autoSaveOnBlur?: unknown, clearWorkspaceOnExit?: unknown}} state - Renderer document status.
    * @param state.name - Current document name.
    * @param state.dirty - Whether any document has unsaved changes.
    * @param state.dirtyCount - Number of changed documents.
    * @param state.autoSaveOnBlur - Whether changed documents save when the app loses focus.
    * @param state.clearWorkspaceOnExit - Whether open documents clear on application exit.
    * @returns {string} The current native window title.
    */
   handle('desktop:document-state', (state) => {
      const count =
         Number.isSafeInteger(state?.dirtyCount) && state.dirtyCount >= 0
            ? state.dirtyCount
            : state?.dirty === true
              ? 1
              : 0;
      documentState = {
         name: policy.text(state?.name ?? '', 1000),
         dirty: state?.dirty === true || count > 0,
         dirtyCount: count,
         autoSaveOnBlur:
            typeof state?.autoSaveOnBlur === 'boolean'
               ? state.autoSaveOnBlur
               : documentState.autoSaveOnBlur,
         clearWorkspaceOnExit:
            typeof state?.clearWorkspaceOnExit === 'boolean'
               ? state.clearWorkspaceOnExit
               : documentState.clearWorkspaceOnExit,
      };
      const title = documentState.name
         ? `${documentState.dirty ? '● ' : ''}${documentState.name} — JFLAP Lite`
         : 'JFLAP Lite';
      mainWindow.setTitle(title);
      mainWindow.setDocumentEdited(documentState.dirty);
      return title;
   });
   /**
    * Completes a native close after the renderer confirms its save decision.
    * @param {{saved?: unknown}} result - Renderer close outcome.
    * @param result.saved - Whether the renderer confirmed its save decision.
    * @returns {Promise<boolean>} Whether the native window was closed.
    */
   handle('desktop:complete-close', async (result) => {
      if (!pendingClose) return false;
      if (result?.saved !== true || documentState.dirty) {
         pendingClose = false;
         return false;
      }
      await workspaceWrite;
      if (documentState.clearWorkspaceOnExit) await clearWorkspaceDocuments();
      // The renderer explicitly acknowledged every modified document, not just the active tab.
      if (!mainWindow || mainWindow.isDestroyed()) {
         pendingClose = false;
         return false;
      }
      closeApproved = true;
      mainWindow.close();
      pendingClose = false;
      return true;
   });
   handle('desktop:read-workspace', async () => {
      try {
         const value = await fs.readFile(workspaceFile(), 'utf8');
         policy.text(value);
         JSON.parse(value);
         return value;
      } catch (error) {
         if (error.code === 'ENOENT') return null;
         throw error;
      }
   });
   handle('desktop:write-workspace', writeWorkspace);
}

/**
 * Returns the caption symbol color for the system color scheme, without inputs.
 * @returns {string} The color of the Windows window controls.
 */
function windowControlSymbolColor() {
   return nativeTheme.shouldUseDarkColors ? '#ffffff' : '#000000';
}

/**
 * Creates the main desktop window without inputs.
 * @returns {Promise<void>} Resolves after the renderer has loaded.
 */
async function createWindow() {
   rendererReady = false;
   const icon = path.join(
      __dirname,
      '../build',
      process.platform === 'win32' ? 'icon.ico' : 'icon.png'
   );
   mainWindow = new BrowserWindow({
      autoHideMenuBar: true,
      title: 'JFLAP Lite',
      width: 1440,
      height: 940,
      minWidth: 1000,
      minHeight: 680,
      show: false,
      ...(existsSync(icon) ? { icon } : {}),
      backgroundColor: '#f3f3f3',
      ...(process.platform === 'win32'
         ? {
              backgroundMaterial: 'mica',
              titleBarStyle: 'hidden',
              titleBarOverlay: {
                 height: 36,
                 color: '#00000000',
                 symbolColor: windowControlSymbolColor(),
              },
           }
         : {}),
      webPreferences: {
         preload: path.join(__dirname, 'preload.cjs'),
         contextIsolation: true,
         nodeIntegration: false,
         sandbox: true,
         webSecurity: true,
         spellcheck: false,
      },
   });
   if (process.platform === 'win32') {
      const window = mainWindow;
      /** Updates caption contrast after a system theme change. Takes no input. @returns {void} No value. */
      const updateControlColor = () => {
         window.setTitleBarOverlay({ symbolColor: windowControlSymbolColor() });
      };
      /** Publishes the current full-screen state without inputs. @returns {void} No value. */
      const updateFullScreen = () => {
         window.webContents.send('desktop:window-fullscreen', window.isFullScreen());
      };
      nativeTheme.on('updated', updateControlColor);
      window.once('closed', () => nativeTheme.off('updated', updateControlColor));
      window.on('enter-full-screen', updateFullScreen);
      window.on('leave-full-screen', updateFullScreen);
      window.webContents.on('dom-ready', updateFullScreen);
   }
   mainWindow.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false)
   );
   mainWindow.webContents.session.setPermissionCheckHandler(() => false);
   mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (policy.externalLink(url)) void shell.openExternal(url);
      return { action: 'deny' };
   });
   mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
   mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
   mainWindow.on('ready-to-show', () => {
      mainWindow.show();
      mainWindow.focus();
   });
   /**
    * Saves, clears, or prompts before closing the workspace.
    * @param {import('electron').Event} event - Native close event.
    * @returns {Promise<void>} Resolves after the close decision is processed.
    */
   mainWindow.on('close', async (event) => {
      if (closeApproved) {
         closeApproved = false;
         return;
      }
      if (pendingClose) {
         event.preventDefault();
         return;
      }
      if (!documentState.dirty && !documentState.clearWorkspaceOnExit) return;
      event.preventDefault();
      if (closePrompt || pendingClose) return;
      if (!documentState.dirty) {
         pendingClose = true;
         command('clear-workspace');
         return;
      }
      closePrompt = true;
      try {
         if (documentState.autoSaveOnBlur) {
            pendingClose = true;
            command('save-all');
            return;
         }
         const message =
            documentState.dirtyCount > 1
               ? `Hay cambios sin guardar en ${documentState.dirtyCount} documentos. ¿Quieres guardarlos antes de salir?`
               : 'Hay cambios sin guardar en un documento. ¿Quieres guardarlos antes de salir?';
         const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'question',
            title: 'Guardar cambios',
            message,
            buttons: ['Guardar todos', 'Descartar', 'Cancelar'],
            defaultId: 0,
            cancelId: 2,
            noLink: true,
         });
         if (response === 1) {
            await workspaceWrite;
            if (documentState.clearWorkspaceOnExit) {
               pendingClose = true;
               command('clear-workspace');
            } else {
               documentState.dirty = false;
               closeApproved = true;
               mainWindow.close();
            }
         } else if (response === 0) {
            pendingClose = true;
            command('save-all');
         }
      } catch (error) {
         pendingClose = false;
         await dialog.showMessageBox(mainWindow, {
            type: 'error',
            title: 'No se pudo cerrar la aplicación',
            message: error.message,
         });
      } finally {
         closePrompt = false;
      }
   });
   mainWindow.webContents.on('render-process-gone', () => {
      pendingClose = false;
      closePrompt = false;
      closeApproved = false;
   });
   mainWindow.on('closed', () => {
      mainWindow = null;
      rendererReady = false;
      pendingClose = false;
   });
   mainWindow.setMenuBarVisibility(false);
   mainWindow.webContents.on('before-input-event', (event, input) => {
      if (process.platform === 'darwin') {
         // Let the renderer handle diagram selection and history shortcuts.
         mainWindow.webContents.setIgnoreMenuShortcuts(
            (input.meta || input.control) && ['z', 'y', 'a'].includes(input.key.toLowerCase())
         );
      }
      const name = shortcutCommand(input);
      if (name) {
         event.preventDefault();
         command(name);
      } else if (input.type === 'keyDown' && input.key === 'F11') {
         event.preventDefault();
         mainWindow.setFullScreen(!mainWindow.isFullScreen());
      }
   });
   if (developmentUrl) await mainWindow.loadURL(developmentUrl);
   else await mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
}

if (hasLock) {
   app.on('second-instance', (_event, arguments_, workingDirectory) => {
      if (mainWindow) {
         if (mainWindow.isMinimized()) mainWindow.restore();
         mainWindow.show();
         mainWindow.focus();
      }
      void receiveFiles(
         arguments_.map((value) =>
            /\.(jff|xml)$/i.test(value) ? path.resolve(workingDirectory, value) : value
         )
      );
   });
   app.on('open-file', (event, file) => {
      event.preventDefault();
      void receiveFiles([file]);
   });
   app.whenReady()
      .then(async () => {
         Menu.setApplicationMenu(
            process.platform === 'darwin'
               ? Menu.buildFromTemplate([
                    { role: 'appMenu' },
                    { role: 'editMenu' },
                    { role: 'windowMenu' },
                 ])
               : null
         );
         registerBridge();
         await receiveFiles(process.argv.slice(app.isPackaged ? 1 : 2));
         await createWindow();
         app.on('activate', () => {
            if (!mainWindow) void createWindow();
         });
      })
      .catch((error) => {
         dialog.showErrorBox('No se pudo iniciar JFLAP Lite', error.message);
         app.quit();
      });
   app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') app.quit();
   });
}
