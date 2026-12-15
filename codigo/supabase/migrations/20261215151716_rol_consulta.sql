-- Rol «consulta» (DA-73): cuenta de demostración del portafolio que solo ve las pantallas de consulta.
-- Sus permisos viven en src/config/permisos.js; aquí solo se admite el valor. Ninguna política RLS usa `rol`.
alter table public.usuario drop constraint usuario_rol_check;
alter table public.usuario add constraint usuario_rol_check
  check (rol in ('receptor', 'lider', 'auxiliar', 'contabilidad', 'cartera', 'consulta'));
