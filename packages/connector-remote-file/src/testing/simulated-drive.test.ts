/**
 * La fuente simulada de la carpeta en la nube responde como la interfaz pública en lo que se usa:
 * el cambio del pedido firmado, qué ve cada cuenta, la búsqueda por nombre dentro de una carpeta,
 * el contenido con `Range` y los permisos de la ficha.
 */
import { parseCredentials, signAssertion } from "@mixto/source-kit/service-account";
import { afterEach, describe, expect, it } from "vitest";
import {
  DRIVE_METADATA_SCOPE,
  DRIVE_READ_ONLY_SCOPE,
  type SimDriveAccount,
  type SimulatedDrive,
  startSimulatedDrive,
} from "./simulated-drive";

const drives: SimulatedDrive[] = [];
afterEach(async () => {
  await Promise.all(drives.splice(0).map((drive) => drive.close()));
});

async function tokenFor(drive: SimulatedDrive, account: SimDriveAccount, scope: string) {
  const assertion = signAssertion(parseCredentials(account.credentials), {
    audience: drive.tokenUrl,
    scope,
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  const response = await fetch(drive.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function rig() {
  const drive = await startSimulatedDrive();
  drives.push(drive);
  const reader = drive.addAccount("lectora");
  const stranger = drive.addAccount("ajena");
  const folder = drive.addFolder("Ventas");
  const file = drive.addFile(folder.id, "marzo 'final'.csv", "id\n1\n2\n");
  drive.addFile(folder.id, "otro.csv", "id\n3\n");
  drive.share(folder, reader, "reader");
  const { body } = await tokenFor(drive, reader, DRIVE_READ_ONLY_SCOPE);
  const token = String(body.access_token);
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${drive.apiUrl}${path}`, { headers: { authorization: `Bearer ${token}`, ...headers } });
  return { drive, reader, stranger, folder, file, token, get };
}

describe("la carpeta en la nube simulada", () => {
  it("cambia un pedido firmado por una ficha, y rechaza uno de otra llave", async () => {
    const { drive, reader } = await rig();
    expect((await tokenFor(drive, reader, DRIVE_READ_ONLY_SCOPE)).status).toBe(200);
    const forged = drive.addAccount("otra");
    const assertion = signAssertion(parseCredentials(forged.credentials), {
      audience: drive.tokenUrl,
      scope: DRIVE_READ_ONLY_SCOPE,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    // El pedido de una cuenta, firmado con la llave de otra.
    const [head = "", , signature = ""] = assertion.split(".");
    const claims = Buffer.from(
      JSON.stringify({
        iss: reader.email,
        scope: DRIVE_READ_ONLY_SCOPE,
        aud: drive.tokenUrl,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    ).toString("base64url");
    const response = await fetch(drive.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${head}.${claims}.${signature}`,
      }),
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("invalid_grant");
  });

  it("busca por nombre dentro de la carpeta, con las comillas escapadas", async () => {
    const { folder, file, get } = await rig();
    const q = `'${folder.id}' in parents and name = 'marzo \\'final\\'.csv' and trashed = false`;
    const response = await get(
      `/drive/v3/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent("files(id,name,size)")}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      kind: "drive#fileList",
      incompleteSearch: false,
      files: [{ id: file.id, name: "marzo 'final'.csv", size: "7" }],
    });
  });

  it("entrega el contenido, también una parte", async () => {
    const { file, get } = await rig();
    const whole = await get(`/drive/v3/files/${file.id}?alt=media`);
    expect(await whole.text()).toBe("id\n1\n2\n");
    const part = await get(`/drive/v3/files/${file.id}?alt=media`, { range: "bytes=0-0" });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("i");
  });

  it("lo que no se compartió no existe para la cuenta, y con permiso de datos no se baja", async () => {
    const { drive, stranger, file } = await rig();
    const { body } = await tokenFor(drive, stranger, DRIVE_READ_ONLY_SCOPE);
    const hidden = await fetch(`${drive.apiUrl}/drive/v3/files/${file.id}`, {
      headers: { authorization: `Bearer ${String(body.access_token)}` },
    });
    expect(hidden.status).toBe(404);
    // Una cuenta que ve el archivo, con una ficha que solo tiene el permiso de los datos.
    const viewer = drive.addAccount("solo-datos");
    drive.share(file, viewer, "reader");
    const { body: metadata } = await tokenFor(drive, viewer, DRIVE_METADATA_SCOPE);
    const headers = { authorization: `Bearer ${String(metadata.access_token)}` };
    expect((await fetch(`${drive.apiUrl}/drive/v3/files/${file.id}`, { headers })).status).toBe(
      200,
    );
    const media = await fetch(`${drive.apiUrl}/drive/v3/files/${file.id}?alt=media`, { headers });
    expect(media.status).toBe(403);
  });

  it("un método que no es GET se rechaza y se cuenta como escritura", async () => {
    const { drive, file, token } = await rig();
    const response = await fetch(`${drive.apiUrl}/drive/v3/files/${file.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}` },
      body: "{}",
    });
    expect(response.status).toBe(403);
    expect(drive.stats.writes).toBe(1);
  });

  it("dice si la cuenta puede editar", async () => {
    const { drive, folder, file, get, reader } = await rig();
    const fields = encodeURIComponent("capabilities/canEdit");
    expect(await (await get(`/drive/v3/files/${file.id}?fields=${fields}`)).json()).toEqual({
      capabilities: { canEdit: false },
    });
    drive.share(folder, reader, "writer");
    expect(await (await get(`/drive/v3/files/${file.id}?fields=${fields}`)).json()).toEqual({
      capabilities: { canEdit: true },
    });
  });
});
