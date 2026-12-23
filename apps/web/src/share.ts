/** Comparte con navigator.share; si no hay, abre WhatsApp; si no, copia al portapapeles. */
export async function shareText(text: string, notify: (message: string) => void): Promise<void> {
  if (navigator.share) {
    try {
      await navigator.share({ text });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
  }
  const opened = window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  // Con noopener, window.open devuelve null aunque abra: copiar también cubre al navegador que lo bloquea.
  try {
    await navigator.clipboard.writeText(text);
    notify(opened ? 'Abierto en WhatsApp. También se copió el texto.' : 'Texto copiado al portapapeles.');
  } catch {
    if (!opened) notify('No se pudo compartir ni copiar el texto.');
  }
}

/** Comparte un link que lleva el código de invitación, para no tener que tipearlo. */
export function shareInvite(groupName: string, inviteCode: string, notify: (message: string) => void): Promise<void> {
  const link = `${window.location.origin}/join/${inviteCode}`;
  return shareText(`♠ Sumate a "${groupName}" en PokerControl:\n${link}`, notify);
}

/**
 * Comparte una imagen con su texto. En el celular, la hoja de compartir adjunta la imagen directamente; donde no se
 * puede adjuntar, la imagen queda en el portapapeles (o se descarga) y se abre WhatsApp con el texto.
 */
export async function shareImageWithText(text: string, png: Blob, filename: string, notify: (message: string) => void): Promise<void> {
  const file = new File([png], filename, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
    }
  }
  let copied = false;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    copied = true;
  } catch {
    const url = URL.createObjectURL(png);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  notify(copied ? 'Imagen copiada: pegala en el chat de WhatsApp junto al texto.' : 'Se descargó la imagen: adjuntala en el chat de WhatsApp.');
}
