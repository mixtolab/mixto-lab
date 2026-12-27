"use client";

/** La carga del componente: lo único de este paquete que llega al navegador antes de usarlo. */
export const load = () => import("./component").then((module) => module.default);
