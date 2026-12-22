// Keep the hub's synchronous navigation contract while optional views load.
// The original account and screen must still own the surface before any
// private reader opens. An early Back releases even a pre-opened handle.
export function communityScreenLoader({ getAccountAccess, isAccountAccessCurrent }) {
  return (load, mount) => options => {
    const lease = getAccountAccess(), { root } = options;
    let closed = false, child, handle = options.handle;
    function close() {
      if (closed) return;
      closed = true;
      if (child) child.close();
      else handle?.close();
    }
    const current = () => !closed && options.isCurrent() && isAccountAccessCurrent(lease);
    function openHandle(request) {
      handle = request.open();
      return handle;
    }
    root.textContent = 'Loading…';
    async function start() {
      try {
        const module = await load();
        if (!current() || root.ownerDocument.hidden) return close();
        root.replaceChildren();
        const view = mount(module, { ...options, isCurrent: current }, openHandle);
        // A mount can synchronously retire its own screen.
        if (closed) view.close();
        else child = view;
      } catch {
        if (current()) root.textContent = 'Could not open this screen. Go back and try again.';
        close();
      }
    }
    return { ready: start(), close, back: () => !closed && child?.back?.() === true,
      canClose: () => closed || child?.canClose?.() !== false };
  };
}
