// One snapshot followed only by invalidation. End-of-stream, malformed
// framing or any later data all retire this view without naming a player.
export async function readPrivateSnapshot(response, watch) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let frame = '';
  while (!frame.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) throw new Error('Feed closed.');
    frame += decoder.decode(value, { stream: true });
    if (frame.length > 2_000_000) throw new Error('Feed too large.');
  }
  if (!frame.startsWith('data: ') || frame.indexOf('\n') !== frame.length - 2) throw new Error('Feed changed.');
  const receipt = JSON.parse(frame.slice(6));
  reader.read().then(watch.retire, watch.retire);
  return receipt;
}
