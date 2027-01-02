import type { Words } from "./words";

export const es: Words = {
  lang: "es",
  home: "/es/",
  privacyPath: "/es/privacidad/",
  other: { lang: "en", name: "English" },
  title: "Mixto Lab: la plataforma de BI que sí es tuya",
  description:
    "BI de código abierto que corre en tu Mac o en tus propios servidores. Conecta tus bases de datos, define tus métricas una vez y publica páginas que tu equipo puede filtrar.",
  nav: { label: "Principal", privacy: "Privacidad", github: "GitHub", home: "Mixto Lab, portada" },
  hero: {
    title: ["La plataforma de BI", "que sí es tuya."],
    lead: "Conecta tus bases de datos, define tus métricas una vez y publica páginas que tu equipo puede filtrar. Corre en tu Mac o en tus propios servidores, y es de código abierto.",
    download: "Descargar para Mac",
    server: "Instalar en un servidor",
    pause: "Detener la luz",
    play: "Volver a mover la luz",
  },
  steps: {
    title: "De tu base de datos a una página que tu equipo lee",
    connect: {
      title: "Conecta lo que ya tienes",
      text: "Solo lee: en tus bases de datos no cambia nada.",
      sources: [
        "PostgreSQL",
        "MySQL",
        "MariaDB",
        "SQL Server",
        "MongoDB",
        "BigQuery",
        "Hojas de cálculo",
        "CSV, Excel, JSON",
      ],
    },
    define: {
      title: "Define cada métrica una vez",
      text: "La venta o el margen viven en un modelo, y todas las páginas los calculan igual.",
      name: "Margen sobre venta",
      formula: ["[margen]", "[venta]"],
      value: "56,1%",
    },
    read: {
      title: "Léela donde estés",
      text: "Armas la página una vez. Funciona en una pantalla grande y en el teléfono, en claro y en oscuro.",
      alt: "Una página de ventas de Mixto Lab en un teléfono, con datos de ejemplo: venta, pedidos, pedido promedio y margen",
    },
  },
  agent: {
    title: "Pídele la página a tu agente",
    text: "Dile a tu propio agente de IA lo que quieres saber. Arma una página de verdad en Mixto Lab y la cambia mientras conversan.",
    points: [
      ["Ve lo que tú puedes ver.", "Un agente tiene los permisos de quien lo autorizó, nunca más."],
      ["Él propone, tú publicas.", "Ningún agente puede publicar una página."],
      ["Apagado hasta que lo enciendas.", "Y cada llamada que hace queda registrada."],
    ],
    pause: "Detener el video",
    play: "Reproducir el video",
    alt: "Alguien le pregunta a su agente qué tiendas van bajo la meta. El agente crea la página en Mixto Lab, agrega un gráfico cuando se lo piden y la persona la publica. Los datos son de ejemplo",
  },
  data: {
    title: "Tus datos no llegan a nosotros.",
    text: "No hay que abrir una cuenta con nosotros ni tenemos copia de tus datos. Esto es lo que sale de la app del Mac, y cuándo.",
    out: [
      ["A GitHub", "Pregunta si hay una versión más nueva. No dice nada de ti ni de tus datos."],
      ["A tus fuentes", "Se conecta directo a las bases de datos y archivos que agregas."],
      ["A Google", "Solo si eliges entrar con Google."],
      ["A un proveedor o agente de IA", "Solo si conectas uno, con tu propia clave."],
    ],
    link: "Leer la política de privacidad",
  },
  run: {
    title: "Empieza hoy",
    mac: {
      title: "En tu Mac",
      text: "Una ventana con un Mixto Lab completo adentro. Todo corre en tu computador. Está firmada y revisada por Apple, y se actualiza sola.",
      note: "Es una versión preliminar. Para Mac con chip de Apple y macOS 13 o posterior.",
    },
    server: {
      title: "En tu servidor",
      text: "Con Docker y 4 GB de memoria. Estas líneas levantan uno para probar en tu propio computador.",
      guide: "Guía de instalación",
    },
  },
  lost: {
    title: "Página no encontrada",
    text: "En esta dirección no hay nada.",
    link: "Ir a la portada",
  },
  foot: {
    label: "Más",
    license: "Gratis y de código abierto, con licencia Apache 2.0.",
    code: "Código",
    versions: "Versiones",
    privacy: "Privacidad",
  },
  privacy: {
    title: "Privacidad",
    metaTitle: "Política de privacidad · Mixto Lab",
    description:
      "Qué hace Mixto Lab con tus datos: qué se queda contigo, qué sale, a quién y para qué.",
    updated: "Actualizada el 1 de enero de 2027",
    lead: "Mixto Lab es un programa de código abierto que corre en tu computador o en tus propios servidores. Nosotros no lo alojamos, así que lo que guardas en él no nos llega. Esta página dice qué sí sale, a quién y para qué.",
    sections: [
      {
        id: "se-queda",
        title: "Lo que se queda contigo",
        body: [
          "Cada instalación guarda sus propios datos: las cuentas de quienes la usan (nombre, correo, grupos y permisos y, si tienen, la contraseña, guardada de una forma que no se puede volver a leer), las conexiones y sus credenciales, que van cifradas, y las páginas, los archivos que subes y el registro de cambios. Guarda también tus borradores, tus páginas favoritas y lo último que elegiste en cada página. Para proteger las cuentas guarda también la dirección y el navegador desde donde se abrió cada sesión.",
          "En la app del Mac todo eso está en tu computador. En un servidor, quien lo administra decide quién lo ve y cuánto tiempo se guarda. Si tu empresa te dio la cuenta, pregúntale a ella: nosotros no tenemos acceso.",
        ],
      },
      {
        id: "uso",
        title: "Lo que anota mientras la usas",
        body: [
          "Cada instalación anota cómo se usa, para encontrar páginas que ya nadie mira, accesos por revisar y consultas que fallan. Nada de esto sale de ella ni nos llega.",
        ],
        list: [
          [
            "Las páginas que abres.",
            "Desde la versión 0.4.7: cuál, cuándo y cuánto tardó en cargar. Se borra a los 90 días; de la última vez que se abrió cada página queda la fecha, sin la persona. Quien arma las páginas ve cuántas personas abrieron cada una, nunca quiénes.",
          ],
          [
            "La última vez que entraste.",
            "Desde la versión 0.4.7, con precisión de una hora. La ve solo quien administra a los miembros.",
          ],
          [
            "Las consultas.",
            "Quién hizo cada una, cuándo, cuánto tardó y cómo terminó, sin los datos que devolvió. Se borra a los 90 días, salvo que quien administra el servidor cambie ese plazo.",
          ],
          [
            "El analista y tus agentes.",
            "Cuándo se usaron, qué leyó cada agente y cuánto costó cada pregunta al analista, nunca lo que se preguntó ni lo que respondió. Lo de los agentes se borra a los 90 días, salvo que un administrador cambie ese plazo. Lo del analista queda mientras exista el espacio.",
          ],
          [
            "Los cambios.",
            "Quién cambió qué, cuándo y desde qué dirección de internet. Queda mientras exista el espacio.",
          ],
        ],
      },
      {
        id: "sale",
        title: "Lo que sale, y cuándo",
        list: [
          [
            "Versiones nuevas.",
            "La app del Mac le pide a GitHub un archivo con la última versión al abrirse, cada hora y cuando vuelves a ella, y descarga la nueva desde ahí. GitHub ve tu dirección de internet, como en cualquier descarga. En esa consulta no va nada de ti ni de tus datos.",
          ],
          [
            "Tus fuentes.",
            "La app se conecta a las bases de datos, archivos, servicios e imágenes cuya dirección le das, con las credenciales que le das.",
          ],
          ["Entrar con Google.", "Solo si lo eliges. Lo explica la sección que sigue."],
          [
            "El analista.",
            "Está apagado hasta que alguien configura un proveedor de IA con su propia clave. Desde ahí, lo que le preguntas y las cifras que necesita para responder van a ese proveedor, bajo sus condiciones.",
          ],
          [
            "Tus agentes.",
            "Están apagados hasta que un administrador los enciende. Un agente recibe lo que puede ver la persona que lo autorizó, dentro del límite puesto a cada conexión.",
          ],
          [
            "En un servidor.",
            "Las invitaciones y los enlaces de contraseña salen por el servidor de correo que puso quien lo administra, y el nombre de su dominio llega a la autoridad que emite su certificado HTTPS.",
          ],
        ],
      },
      {
        id: "google",
        title: "Entrar con Google",
        body: [
          "Es opcional: siempre puedes usar un correo y una contraseña. Si lo eliges, la app le pide a Google los datos básicos de tu cuenta: un identificador, tu correo y si está verificado, tu nombre y tu foto.",
          "La app usa el correo para encontrar la cuenta que le corresponde, el nombre para completar la tuya si es nueva, y el identificador para reconocerte la próxima vez. Esos tres quedan en tu instalación. No usa ni guarda la foto, ni las claves de acceso que entrega Google. No pide leer tus mensajes, tus archivos, tu calendario ni tus contactos.",
          "Todo esto pasa entre tu instalación y Google. No pasa por nosotros: no lo recibimos, no lo vendemos, no lo compartimos, no lo usamos para publicidad ni para entrenar ninguna IA.",
          "Para deshacerlo, desconecta Google en «Tu cuenta», dentro de la app, y quita el acceso en [tu cuenta de Google](https://myaccount.google.com/connections).",
          "El uso y la transferencia que hace Mixto Lab de la información recibida de las API de Google cumplen la [Política de Datos del Usuario de los Servicios de las API de Google](https://developers.google.com/terms/api-services-user-data-policy), incluidos los requisitos de uso limitado.",
          "Conectar una hoja de cálculo, una carpeta de Drive o BigQuery es otra cosa: usa una credencial que tú creas en tu propio proyecto de Google, y no tiene que ver con cómo entras.",
        ],
      },
      {
        id: "sitio",
        title: "Este sitio web",
        body: [
          "No tiene cookies, ni analítica, ni nada cargado desde otras empresas. Lo sirve Cloudflare, que para entregarlo y protegerlo ve tu dirección de internet y tu navegador. Las descargas vienen de GitHub, que tiene [su propia política](https://docs.github.com/es/site-policy/privacy-policies/github-general-privacy-statement).",
        ],
      },
      {
        id: "escribir",
        title: "Si nos escribes",
        body: [
          "Recibimos tu dirección y lo que nos cuentas, y lo usamos solo para responderte. El mensaje pasa por Cloudflare y queda en un buzón de Google. Puedes pedirnos una copia, que lo corrijamos o que lo borremos.",
        ],
      },
      {
        id: "cambios",
        title: "Cambios y contacto",
        body: [
          "Si esto cambia, la versión nueva estará en esta página con su fecha. Para cualquier pregunta sobre tus datos, escribe a [hola@mixtolab.com](mailto:hola@mixtolab.com).",
        ],
      },
    ],
  },
};
