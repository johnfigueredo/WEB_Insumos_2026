const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');
const csv = require('csv-parser');

// 1. Inicializar Firebase Admin
const serviceAccount = require('../config/firebase-key.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();
const csvFilePath = path.join(__dirname, '../Base_Datos_Insumos.csv');

console.log('🚀 [START] Iniciando el script de lectura del CSV...');

if (!fs.existsSync(csvFilePath)) {
    console.error(`❌ ERROR CRÍTICO: No se encontró el archivo CSV en la ruta: ${csvFilePath}`);
    process.exit(1);
}

let contadorFilas = 0;
let filasSubidas = 0;

// 2. Procesar con separador de punto y coma (;) para configuración regional de Excel en Colombia
fs.createReadStream(csvFilePath)
  .pipe(csv({
    separator: ';', // <-- ESTA ES LA CLAVE: Le dice a Node que separe por punto y coma
    mapHeaders: ({ header }) => header.trim().toLowerCase()
  }))
  .on('headers', (headers) => {
    console.log('📊 Cabeceras mapeadas correctamente:', headers);
  })
  .on('data', async (row) => {
    contadorFilas++;
    try {
      const nuevoInsumo = {
        codigo_qr: (row.codigo_qr || '').trim(),
        nombre_area: (row.nombre_area || '').trim(),
        piso: row.piso || '',
        indicaciones_area: (row.indicaciones_area || '').trim(),
        codigo_gfh: (row.codigo_gfh || '').trim(),
        gfh: (row.gfh || '').trim(),
        ubicacion_dentro_area: (row.ubicacion_dentro_area || '').trim(),
        tipo_insumo: (row.tipo_insumo || '').trim(),
        porcentaje_actual: 100,
        estado_alerta: 'Normal',
        ultima_actualizacion: admin.firestore.FieldValue.serverTimestamp()
      };

      // Si la fila realmente está vacía, ignorarla
      if (!nuevoInsumo.codigo_qr) return;

      filasSubidas++;
      await db.collection('areas_hospital').add(nuevoInsumo);
      console.log(`✅ [${filasSubidas}/1309] Subido con éxito: ${nuevoInsumo.codigo_qr} -> ${nuevoInsumo.ubicacion_dentro_area}`);

    } catch (error) {
      console.error(`❌ Error procesando la fila ${contadorFilas}:`, error);
    }
  })
  .on('end', () => {
    console.log(`\n🎉 [FIN] ¡Proceso terminado!`);
    console.log(`📊 Total líneas leídas del CSV: ${contadorFilas}`);
    console.log(`🚀 Total registros inyectados en Firestore: ${filasSubidas}`);
  })
  .on('error', (err) => {
    console.error('❌ Error general leyendo el flujo del archivo:', err);
  });