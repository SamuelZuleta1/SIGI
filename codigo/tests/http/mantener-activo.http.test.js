// DA-74 — GET /mantener-activo: el cron diario de Vercel hace una lectura mínima con el secreto CRON_SECRET.
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { crearApp } from '../../src/app.js';
import { crearControlIncapacidades } from '../../src/controllers/control-incapacidades.js';
import { crearBaseDeDatosFalsa } from '../helpers/base-de-datos-falsa.js';
import { crearCorreoFalso } from '../helpers/correo-falso.js';
import { crearSesionFalsa } from '../helpers/sesion-falsa.js';

function crear(secretoCron) {
  const baseDeDatos = crearBaseDeDatosFalsa();
  const lectura = vi.spyOn(baseDeDatos, 'consultarEntidades');
  const control = crearControlIncapacidades({ baseDeDatos, correo: crearCorreoFalso().correo });
  return { app: crearApp({ sesion: crearSesionFalsa(), control, secretoCron }), lectura };
}

describe('DA-74 — mantener activo Supabase (cron de Vercel)', () => {
  it('con el secreto correcto lee la base y responde ok, sin sesión', async () => {
    const { app, lectura } = crear('secreto-de-prueba');
    const res = await request(app).get('/mantener-activo').set('Authorization', 'Bearer secreto-de-prueba');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ estado: 'ok' });
    expect(lectura).toHaveBeenCalledTimes(1);
  });

  it.each([['sin cabecera', null], ['con otro secreto', 'Bearer otro'], ['sin «Bearer»', 'secreto-de-prueba']])(
    '%s: 401 y no toca la base',
    async (_, cabecera) => {
      const { app, lectura } = crear('secreto-de-prueba');
      const peticion = request(app).get('/mantener-activo');
      const res = await (cabecera ? peticion.set('Authorization', cabecera) : peticion);
      expect(res.status).toBe(401);
      expect(lectura).not.toHaveBeenCalled();
    },
  );

  it('sin CRON_SECRET configurado la ruta no existe: pide iniciar sesión y no toca la base', async () => {
    const { app, lectura } = crear(undefined);
    const res = await request(app).get('/mantener-activo').set('Authorization', 'Bearer undefined');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/iniciar-sesion');
    expect(lectura).not.toHaveBeenCalled();
  });
});
