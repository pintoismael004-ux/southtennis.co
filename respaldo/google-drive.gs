/* South Tennis — respaldo diario a Google Drive.
   Cada noche guarda una copia de TODAS las tablas en la carpeta "Respaldos South Tennis" de tu Drive.
   Conserva los últimos 60 días y, además, el del día 1 de cada mes para siempre.

   Instalar (una sola vez):
   1. script.google.com → Nuevo proyecto → borra lo que haya y pega este archivo.
   2. Engranaje (Configuración del proyecto) → Propiedades de la secuencia de comandos → agrega
      CLAVE = la clave_del_respaldo que mostró arreglos_1_antes.sql.
      (No la escribas aquí en el código: con esa clave se lee toda la información.)
   3. Vuelve al editor, elige la función "instalar" y toca Ejecutar. Acepta los permisos.
   Eso hace el primer respaldo y lo programa todos los días a las 2 a. m. Si alguno falla, Google te avisa por correo.
   No incluye las fotos (zapatos y comprobantes), solo los datos. */
const URL_SB = 'https://imjdjitpxuwulpsgezdf.supabase.co/rest/v1/rpc/respaldo';
const LLAVE_PUBLICA = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImltamRqaXRweHV3dWxwc2dlemRmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODExOTA3NjgsImV4cCI6MjA5Njc2Njc2OH0.Qz0uaCqGumORrkq0UNXcXnmG-hjTgiYMDxCM_I-AU2M';
const CARPETA = 'Respaldos South Tennis';
const DIAS = 60;

function instalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('respaldar').timeBased().everyDays(1).atHour(2).inTimezone('America/Bogota').create();
  respaldar();
}

function respaldar() {
  const clave = PropertiesService.getScriptProperties().getProperty('CLAVE');
  if (!clave) throw new Error('Falta la propiedad CLAVE');
  const r = UrlFetchApp.fetch(URL_SB, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { apikey: LLAVE_PUBLICA, Authorization: 'Bearer ' + LLAVE_PUBLICA },
    payload: JSON.stringify({ p_clave: clave }),
  });
  const txt = r.getContentText();
  if (r.getResponseCode() !== 200) throw new Error('No se pudo respaldar: ' + r.getResponseCode() + ' ' + txt.slice(0, 200));
  if (!JSON.parse(txt).tablas) throw new Error('El respaldo llegó vacío');

  const it = DriveApp.getFoldersByName(CARPETA);
  const carpeta = it.hasNext() ? it.next() : DriveApp.createFolder(CARPETA);
  const hoy = Utilities.formatDate(new Date(), 'America/Bogota', 'yyyy-MM-dd');
  carpeta.createFile('south-tennis-' + hoy + '.json', txt, 'application/json');

  // borra (a la papelera) los viejos de esta carpeta, menos el día 1 de cada mes
  const limite = new Date(Date.now() - DIAS * 864e5);
  const archivos = carpeta.getFiles();
  while (archivos.hasNext()) {
    const a = archivos.next();
    if (/^south-tennis-\d{4}-\d{2}-\d{2}\.json$/.test(a.getName()) && !/-01\.json$/.test(a.getName()) && a.getDateCreated() < limite) a.setTrashed(true);
  }
}
