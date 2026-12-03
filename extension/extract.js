/* Injected only for the second pass of a similar-site check, and only when
 * the user has granted the optional "Access your data for all websites"
 * permission. Returns a short plain-text sample of the page's main content;
 * the background passes it to the local native host (Ollama on this computer) and
 * nothing is stored. No page content is changed. */
(() => {
  try {
    const root = document.querySelector("main, article, [role=main]") || document.body;
    if (!root) return null;
    const c = root.cloneNode(true);
    c.querySelectorAll("script,style,noscript,template,nav,header,footer,aside,form,svg,iframe,button,select," +
      "[role=navigation],[role=banner],[role=contentinfo],[aria-hidden=true]").forEach(e => e.remove());
    const text = (c.textContent || "").replace(/\s+/g, " ").trim().slice(0, 20000);
    const meta = document.querySelector('meta[name="description"], meta[property="og:description"]');
    return { text, description: meta ? String(meta.content || "").slice(0, 500) : "" };
  } catch (e) {
    return null;
  }
})();
