export async function sendAlert(url: string, title: string, message: string): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Title: asciiHeader(`paseo-pulse: ${title}`),
      Tags: "warning",
      "Content-Type": "text/plain; charset=utf-8",
    },
    body: message,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
}

function asciiHeader(value: string): string {
  return value.replace(/[^\x20-\x7e]/g, "?");
}
