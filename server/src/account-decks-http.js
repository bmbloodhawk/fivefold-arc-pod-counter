export async function accountDeckRoute({ req, url, parts, readBody, account, accountHistory, deckLists }) {
  if (req.method === 'POST' && url.pathname === '/api/account/decks') {
    const accountId = await account(req);
    return { status: 201, data: { deck: await accountHistory.createDeck(accountId, await readBody()) } };
  }
  if (req.method === 'GET' && url.pathname === '/api/account/decks') {
    const accountId = await account(req);
    return { status: 200, data: { decks: await accountHistory.decks(accountId, {
      includeArchived: url.searchParams.get('archived') === 'all',
    }) } };
  }
  if (req.method === 'PATCH' && parts[0] === 'api' && parts[1] === 'account' && parts[2] === 'decks' && parts[3]) {
    const accountId = await account(req);
    const body = await readBody();
    const update = () => accountHistory.updateDeck(accountId, parts[3], body);
    const deck = deckLists ? await deckLists.withMetadataChange(accountId, parts[3], update,
      { retireShares: typeof body?.archived === 'boolean' }) : await update();
    return { status: 200, data: { deck } };
  }
  if (req.method === 'DELETE' && parts[0] === 'api' && parts[1] === 'account' && parts[2] === 'decks' && parts[3]) {
    const accountId = await account(req);
    const remove = async () => {
      await accountHistory.removeDeck(accountId, parts[3]);
      // A second DELETE finishes cleanup if the first request was interrupted.
      await deckLists?.remove(accountId, parts[3]);
    };
    if (deckLists) await deckLists.withMetadataChange(accountId, parts[3], remove);
    else await remove();
    return { status: 204, data: {} };
  }
  return null;
}
