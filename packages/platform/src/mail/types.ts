/**
 * Mail sending. It is the minimum F0 needs: a text message to a person. Later phases (the mail
 * channel of F4) add theirs on this same contract.
 */
export interface MailMessage {
  /** A single destination address. */
  to: string;
  subject: string;
  /** Plain text. Line breaks are respected. */
  text: string;
  /** Name that goes with the sender's address. */
  fromName?: string;
}

export interface Mailer {
  /**
   * Delivers the message to the mail server. It ends when the server accepted it; if it did not
   * accept it, it throws. The server accepting it does not prove that it reaches the mailbox.
   */
  send(message: MailMessage): Promise<void>;
}
