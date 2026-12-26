# Gato Gastos

App web para llevar las finanzas de la casa entre dos personas ("el gato" y "la gata"):
gastos comunes 50/50 con balance automático, cuentas mensuales o en cuotas, el pie del crédito
hipotecario, deseos, y una sección privada para cada uno.

- Frontend: un solo `index.html` (sin frameworks), servido como sitio estático en Vercel.
- Backend: Supabase (cuentas con correo y clave, base de datos con seguridad por filas, cambios en vivo).

## Puesta en marcha

### 1. Supabase
1. En **SQL Editor**, pega y ejecuta `supabase/schema.sql`.
2. Agrega los dos correos que pueden usar la app (el dueño es `gato`, su pareja `gata`):
   ```sql
   insert into public.permitidos (email, rol) values
     ('correo-del-gato@ejemplo.com', 'gato'),
     ('correo-de-la-gata@ejemplo.com', 'gata');
   ```
3. En **Authentication → URL Configuration**:
   - Site URL: `https://gatogastos.vercel.app`
   - Redirect URLs: `https://gatogastos.vercel.app/**`
4. Despliega la función `supabase/functions/gg-acceso`.
5. En **Project Settings → API** copia la *Project URL* y la *anon / publishable key*.

### 2. Vercel
En **Settings → Environment Variables** del proyecto agrega:

| Nombre | Valor |
| --- | --- |
| `SUPABASE_URL` | Project URL de Supabase |
| `SUPABASE_ANON_KEY` | anon / publishable key |

Luego vuelve a desplegar (**Deployments → Redeploy**). Sin estas variables la app abre en modo ejemplo.

La anon key es pública por diseño: lo que protege los datos son las políticas de `schema.sql`
(solo los correos de `permitidos` pueden leer y escribir, y lo privado solo lo ve su dueño).

## Uso
- Se entra con usuario y clave. La cuenta del dueño se crea primero y se registra en la tabla `miembros`.
- En su perfil (foto arriba a la derecha) el gato toca **Invitar a la gata**: la app genera un código de un solo uso,
  válido por 7 días, que se le pasa por WhatsApp. Con él, la gata toca **Crear cuenta** y elige su usuario y clave.
- En su perfil cada persona puede **cambiar su clave**.
- **¿Olvidaste tu clave?** pide el usuario y envía un código de un solo uso, válido por 30 minutos, al correo del gato,
  quien se lo pasa a quien lo pidió. Requiere una llave de Resend guardada como secreto `RESEND_API_KEY` en
  **Supabase → Edge Functions → Secrets**, con una cuenta de Resend creada con ese mismo correo.
- La función `supabase/functions/gg-acceso` resuelve la entrada con usuario y la creación de cuentas.

## Deseos con opciones

Cada deseo guarda `opciones` (link, nombre, precio, foto y `votos` por persona en Necesario, Conveniente y Estética) y `elegida`. No requiere cambios en la base de datos.

La foto sale de `api/vista.js`, una función de Vercel que abre el link y lee la imagen, el nombre y el precio que publica la tienda. Solo responde a miembros con sesión y usa las mismas variables de entorno. Algunas tiendas bloquean estas consultas; en ese caso queda el ícono.

## Avisos al teléfono

`api/avisos.js` envía avisos con Web Push: cada mañana, las cuentas que vencen en 3 días, mañana u hoy; y al momento, lo que anota la otra persona. Cada teléfono se guarda en la colección privada `p:avisos`, así que no requiere cambios en la base de datos.

1. Ejecuta `node claves-avisos.mjs` y agrega las tres variables que imprime en Vercel: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `CRON_SECRET`.
2. Agrega también `SUPABASE_SERVICE_ROLE_KEY` (Supabase → Project Settings → API). Es secreta: solo va en Vercel, nunca en el código.
3. Vuelve a desplegar. En cada teléfono, toca la campana y **Activar avisos**. En iPhone (iOS 16.4 o posterior) la app debe estar agregada a la pantalla de inicio.

Si cambias las llaves VAPID, hay que activar los avisos de nuevo en cada teléfono.

## Desarrollo local
```bash
SUPABASE_URL=... SUPABASE_ANON_KEY=... node build.mjs
cd public && python3 -m http.server 8000
```
