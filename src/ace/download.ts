export async function descargarZipEstatico(nombreArchivo: string): Promise<void> {
  const url = `${import.meta.env.BASE_URL}${nombreArchivo}`;
  const resp = await fetch(url, {cache: 'no-store'});
  if (!resp.ok) {
    throw new Error(`No se encontró ${nombreArchivo} (HTTP ${resp.status}).`);
  }
  const buffer = await resp.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const esZipValido = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!esZipValido) {
    throw new Error(
      `El servidor devolvió una página HTML en lugar del archivo ZIP (${nombreArchivo}). Sincroniza los cambios con GitHub y recarga la página.`,
    );
  }
  const blob = new Blob([bytes], {type: 'application/zip'});
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = nombreArchivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
}
