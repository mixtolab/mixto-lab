/**
 * Envío de correo. Es lo mínimo que F0 necesita: un mensaje de texto a una persona. Las fases
 * siguientes (el canal de correo de F4) suman lo suyo sobre este mismo contrato.
 */
export interface MailMessage {
  /** Una sola dirección de destino. */
  to: string;
  subject: string;
  /** Texto plano. Los saltos de línea se respetan. */
  text: string;
  /** Nombre que acompaña a la dirección del remitente. */
  fromName?: string;
}

export interface Mailer {
  /**
   * Entrega el mensaje al servidor de correo. Termina cuando el servidor lo aceptó; si no lo
   * aceptó, lanza. Que el servidor lo acepte no prueba que llegue a la casilla.
   */
  send(message: MailMessage): Promise<void>;
}
