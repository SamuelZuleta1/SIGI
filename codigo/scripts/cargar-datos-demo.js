// Datos ficticios para la demostración pública del portafolio (DA-73).
// BORRA los datos de negocio (incapacidades, colaboradores, pagos, conciliaciones, reportes y los archivos del bucket;
// conserva entidades y usuarios) y carga casos inventados pasando por las rutas reales de la app, con las sesiones de
// los usuarios de demostración: los datos cumplen las mismas reglas que un uso real. Los correos no se envían.
// Uso: node scripts/cargar-datos-demo.js --confirmar   (requiere `npm run db:usuarios` y DEMO_PASSWORD en .env)
import 'dotenv/config';
import request from 'supertest';
import { crearApp } from '../src/app.js';
import { BUCKET_DOCUMENTOS, crearClienteServidor } from '../src/config/supabase.js';
import { crearControlIncapacidades } from '../src/controllers/control-incapacidades.js';
import { crearBaseDeDatos } from '../src/persistence/base-de-datos.js';
import { hoyEnColombia } from '../src/servicios/dias-habiles.js';
import { crearServicioCorreo } from '../src/servicios/correo.js';
import { crearServicioSesion } from '../src/servicios/sesion.js';

if (!process.argv.includes('--confirmar')) {
  console.error('Este script BORRA los datos de la base vinculada. Ejecútelo con --confirmar.');
  process.exit(1);
}

const servidor = crearClienteServidor();
const transporte = { sendMail: async () => {} }; // sin correos reales
const destinatarios = { auxiliar: 'a@sigi.test', coordinacion: 'c@sigi.test', contabilidad: 'ct@sigi.test', cartera: 'ca@sigi.test', sgsst: 's@sigi.test', gestionDocumental: 'g@sigi.test' };
const correo = crearServicioCorreo({ transporte, remitente: 'SIGI <sigi@sigi.test>', destinatarios });
const app = crearApp({ sesion: crearServicioSesion(), control: crearControlIncapacidades({ baseDeDatos: crearBaseDeDatos(servidor), correo }) });

const comprobar = ({ data, error }) => {
  if (error) throw error;
  return data;
};
const hoy = hoyEnColombia();
const haceDias = (n) => {
  const f = new Date(`${hoy}T12:00:00Z`);
  f.setUTCDate(f.getUTCDate() - n);
  return f.toISOString().slice(0, 10);
};

// PDF mínimo válido de una página con un texto, para que «Ver documento» abra algo legible.
function pdf(texto) {
  const contenido = `BT /F1 18 Tf 72 720 Td (${texto.replace(/[()\\]/g, '')}) Tj 0 -28 Td /F1 12 Tf (Documento ficticio de la demostracion de SIGI.) Tj ET`;
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let salida = '%PDF-1.4\n';
  const posiciones = objetos.map((o, i) => {
    const pos = salida.length;
    salida += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return pos;
  });
  const xref = salida.length;
  salida += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n${posiciones.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`;
  salida += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(salida, 'latin1');
}

async function limpiar() {
  const bucket = servidor.storage.from(BUCKET_DOCUMENTOS);
  async function listar(carpeta) {
    const elementos = comprobar(await bucket.list(carpeta, { limit: 1000 }));
    const rutas = [];
    for (const e of elementos) {
      const ruta = carpeta ? `${carpeta}/${e.name}` : e.name;
      rutas.push(...(e.id ? [ruta] : await listar(ruta)));
    }
    return rutas;
  }
  const rutas = await listar('');
  for (let i = 0; i < rutas.length; i += 100) comprobar(await bucket.remove(rutas.slice(i, i + 100)));
  // Orden por claves foráneas; incapacidad borra en cascada documentos, radicaciones, seguimientos, pagos, etc.
  for (const tabla of ['reporte', 'pago', 'pago_consignado', 'conciliacion', 'incapacidad', 'colaborador']) {
    comprobar(await servidor.from(tabla).delete().gte('id', 0));
  }
  console.log(`Borrado: ${rutas.length} archivos y los datos de negocio.`);
}

// Peticiones como un navegador del mismo sitio (DA-62).
const agentes = {};
const enviar = (rol, ruta) => agentes[rol].post(ruta).set('Sec-Fetch-Site', 'same-origin');
const esperar303 = (res, paso) => {
  if (res.status !== 303 && res.status !== 302) {
    const detalle = String(res.text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').match(/(Revise|No |La |El |Escriba|Su )[^.]{0,160}/)?.[0];
    throw new Error(`${paso}: HTTP ${res.status} ${detalle ?? ''}`);
  }
  return res;
};

async function iniciarSesion(rol) {
  const usuario = `${rol}1@sigi.test`;
  const agente = request.agent(app);
  const res = await agente.post('/iniciar-sesion').set('Sec-Fetch-Site', 'same-origin').type('form')
    .send({ correo: usuario, contrasena: process.env.DEMO_PASSWORD });
  if (res.status !== 302) throw new Error(`No entró ${usuario}: revise DEMO_PASSWORD y \`npm run db:usuarios\``);
  agentes[rol] = agente;
}

// «rechazada» y «faltantes» son finales: se tratan aparte en cargarCaso.
const ORDEN = ['registrada', 'faltantes', 'verificada', 'transcrita', 'rechazada', 'cobrada', 'demora', 'juridico', 'pagada', 'conciliada', 'archivada'];
const llega = (caso, nivel) => ORDEN.indexOf(caso.nivel) >= ORDEN.indexOf(nivel) && !(caso.nivel === 'faltantes' && nivel !== 'faltantes');

// [nombre, tipo, entidad, inicio hace N días, días, hasta dónde llega, reemplazo]
const CASOS = [
  ['Ana María Restrepo', 'enfermedad_general', 'Nueva EPS', 8, 3, 'registrada', 'Mónica Duque'],
  ['Luis Fernando Ocampo', 'enfermedad_general', 'Salud Total', 12, 4, 'faltantes'],
  ['Paula Andrea Giraldo', 'accidente_laboral', 'ARL SURA', 15, 6, 'verificada', 'Héctor Rendón'],
  ['Jorge Iván Castaño', 'enfermedad_general', 'SURA EPS', 20, 5, 'transcrita'],
  ['Diana Marcela López', 'accidente_transito', 'Salud Total', 25, 10, 'transcrita', 'Felipe Correa'],
  ['Andrés Felipe Henao', 'enfermedad_general', 'Nueva EPS', 35, 3, 'rechazada'],
  ['Carolina Valencia', 'enfermedad_general', 'Asmet Salud', 45, 8, 'cobrada'],
  ['Carolina Valencia', 'enfermedad_general', 'Asmet Salud', 58, 2, 'cobrada'],
  ['Santiago Arango', 'enfermedad_general', 'Nueva EPS', 60, 7, 'demora'],
  ['Natalia Cardona', 'enfermedad_laboral', 'ARL SURA', 75, 15, 'juridico'],
  ['Julián Mejía', 'enfermedad_general', 'SURA EPS', 90, 5, 'pagada'],
  ['Valentina Ríos', 'enfermedad_general', 'Salud Total', 100, 4, 'conciliada'],
  ['Sofía Montoya', 'enfermedad_general', 'Nueva EPS', 110, 100, 'transcrita'],
  ['Camilo Zapata', 'accidente_laboral', 'ARL SURA', 120, 12, 'archivada', 'Esteban Gil'],
  ['Daniel Ospina', 'enfermedad_general', 'Salud Total', 130, 125, 'cobrada'],
  ['Laura Patricia Gómez', 'enfermedad_general', 'Nueva EPS', 140, 6, 'archivada'],
  ['Jorge Iván Castaño', 'enfermedad_general', 'SURA EPS', 150, 3, 'pagada'],
  ['Mateo Salazar', 'enfermedad_general', 'Asmet Salud', 160, 9, 'conciliada'],
  ['Ana María Restrepo', 'enfermedad_general', 'Nueva EPS', 170, 4, 'archivada'],
].map(([nombre, tipo, entidad, hace, dias, nivel, reemplazo]) => ({ nombre, tipo, entidad, hace, dias, nivel, reemplazo }));

const correoDe = (nombre) =>
  `${nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(' ').filter((_, i, p) => i === 0 || i === p.length - 1).join('.')}@sigi.test`;
const DOCUMENTOS = {
  enfermedad_general: (dias) => (dias > 2 ? ['soporte_incapacidad', 'epicrisis'] : ['soporte_incapacidad']),
  accidente_laboral: () => ['soporte_incapacidad', 'epicrisis'],
  enfermedad_laboral: () => ['soporte_incapacidad', 'epicrisis'],
  accidente_transito: () => ['soporte_incapacidad', 'epicrisis', 'furips'],
};
const valorDe = (caso) => caso.dias * 48_000; // pesos, ficticio

async function cargarCaso(caso, entidades) {
  const res = esperar303(await enviar('receptor', '/incapacidades').type('form').send({
    colaborador: caso.nombre, correoColaborador: correoDe(caso.nombre), tipo: caso.tipo, entidad: String(entidades[caso.entidad]),
    fechaInicio: haceDias(caso.hace), diasIncapacidad: String(caso.dias), fechaRecepcion: haceDias(caso.hace - 1),
  }), `registro ${caso.nombre}`);
  const id = Number(/registrada=(\d+)/.exec(res.headers.location)?.[1]);
  caso.id = id;

  const tipos = DOCUMENTOS[caso.tipo](caso.dias).filter((t) => caso.nivel !== 'faltantes' || t !== 'epicrisis');
  let subida = enviar('receptor', `/incapacidades/${id}/documentos`);
  for (const t of tipos) subida = subida.attach(t, pdf(`${t.replace(/_/g, ' ')} - ${caso.nombre}`), { filename: `${t}.pdf`, contentType: 'application/pdf' });
  esperar303(await subida, `documentos ${id}`);

  if (caso.reemplazo) esperar303(await enviar('lider', `/incapacidades/${id}/reemplazo`).type('form').send({ reemplazo: caso.reemplazo }), `reemplazo ${id}`);
  if (caso.nivel === 'faltantes') {
    esperar303(await enviar('auxiliar', `/incapacidades/${id}/faltantes`).type('form').send('faltantes=epicrisis'), `faltantes ${id}`);
    return;
  }
  if (!llega(caso, 'verificada')) return;
  esperar303(await enviar('auxiliar', `/incapacidades/${id}/verificacion`).type('form').send({}), `verificación ${id}`);
  if (!llega(caso, 'transcrita')) return;

  const radicar = (n) => enviar('auxiliar', `/incapacidades/${id}/radicacion`).field('radicado', `RAD-${id}-${n}`)
    .attach('evidencia', pdf(`Radicado RAD-${id}-${n}`), { filename: 'portal.pdf', contentType: 'application/pdf' });
  esperar303(await radicar(1), `radicación ${id}`);
  if (caso.nivel === 'transcrita') return;
  if (caso.nivel === 'rechazada') {
    esperar303(await enviar('auxiliar', `/incapacidades/${id}/rechazo`).type('form').send({ causal: 'Soporte ilegible' }), `rechazo ${id}`);
    return;
  }

  esperar303(await enviar('auxiliar', `/incapacidades/${id}/cobro`).type('form').send({ tiempoPago: '30' }), `cobrada ${id}`);
  // La fecha de cobro real queda en el pasado (solo se toca esta columna, como en la prueba T-31).
  const diasCobrada = llega(caso, 'demora') ? Math.max(caso.hace - 10, 45) : Math.min(caso.hace - 5, 20);
  comprobar(await servidor.from('incapacidad').update({ fecha_cobrada: haceDias(diasCobrada) }).eq('id', id));
  if (!llega(caso, 'demora')) return;
  if (caso.nivel === 'demora' || caso.nivel === 'juridico') {
    esperar303(await enviar('auxiliar', `/incapacidades/${id}/seguimiento`)
      .attach('evidencia', pdf(`Consulta de pago - ${caso.nombre}`), { filename: 'consulta.pdf', contentType: 'application/pdf' }), `seguimiento ${id}`);
  }
  if (caso.nivel === 'juridico') {
    for (const n of [1, 2]) {
      esperar303(await enviar('auxiliar', `/incapacidades/${id}/requerimiento`).type('form')
        .send({ fundamentos: `Requerimiento ${n}: el pago está vencido según el procedimiento de incapacidades.` }), `requerimiento ${id}`);
    }
    esperar303(await enviar('auxiliar', `/incapacidades/${id}/traslado`).type('form')
      .send({ causal: 'deterioro', motivo: 'Sin pago tras dos requerimientos' }), `traslado ${id}`);
    esperar303(await enviar('cartera', `/incapacidades/${id}/decision`).type('form').send({ decision: 'recuperar' }), `decisión ${id}`);
    return;
  }
  if (!llega(caso, 'pagada')) return;
  const valor = valorDe(caso).toLocaleString('es-CO');
  esperar303(await enviar('auxiliar', `/incapacidades/${id}/pago`).type('form')
    .send({ valor, fechaPago: haceDias(Math.max(caso.hace - 40, 3)), origen: 'cobro' }), `pago ${id}`);
}

async function conciliarYArchivar(entidades) {
  const porEntidad = Map.groupBy(CASOS.filter((c) => llega(c, 'conciliada') && c.nivel !== 'juridico'), (c) => c.entidad);
  for (const [entidad, casos] of porEntidad) {
    const extra = entidad === 'Nueva EPS' ? [['Ana María Restrepo', 3, 144_000]] : []; // consignado sin pago: queda en saldos
    const filas = [...casos.map((c) => [c.nombre, c.dias, valorDe(c)]), ...extra];
    esperar303(await enviar('contabilidad', '/pagos-consignados').type('form').send({
      entidad: String(entidades[entidad]),
      colaborador: [...filas.map((f) => f[0]), ''], dias: [...filas.map((f) => String(f[1])), ''],
      valor: [...filas.map((f) => f[2].toLocaleString('es-CO')), ''],
    }), `consignados ${entidad}`);
    const pagos = comprobar(await servidor.from('pago').select('id').in('incapacidad_id', casos.map((c) => c.id))).map((p) => String(p.id));
    esperar303(await enviar('auxiliar', '/conciliacion').type('form').send({ entidad: String(entidades[entidad]), pagos }), `conciliación ${entidad}`);
  }
  for (const caso of CASOS.filter((c) => c.nivel === 'archivada')) {
    esperar303(await enviar('auxiliar', `/incapacidades/${caso.id}/archivo`).type('form').send({}), `archivo ${caso.id}`);
    esperar303(await enviar('auxiliar', `/incapacidades/${caso.id}/archivo/envio`).type('form').send({ entregado: 'si' }), `entrega ${caso.id}`);
  }
}

// Primero las sesiones: si alguna falla, no se borra nada.
for (const rol of ['receptor', 'lider', 'auxiliar', 'contabilidad', 'cartera']) await iniciarSesion(rol);
await limpiar();
const entidades = Object.fromEntries(comprobar(await servidor.from('entidad').select('id, nombre')).map((e) => [e.nombre, e.id]));
for (const caso of CASOS) {
  await cargarCaso(caso, entidades);
  console.log(`#${caso.id} ${caso.nombre} → ${caso.nivel}`);
}
await conciliarYArchivar(entidades);
console.log(`Listo: ${CASOS.length} incapacidades ficticias.`);
