/* Used only by the session chat glance, and only when page access is already
 * granted. Returns the tail of the visible conversation. Nothing is stored. */
(() => {
  try {
    function shown(el) {
      if (!el || el.closest("input, textarea, select, form")) return "";
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return "";
      return (el.innerText || "").replace(/\s+/g, " ").trim();
    }
    const nodes = document.querySelectorAll('[data-message-author-role], [data-testid*="message"], article');
    const bits = [];
    for (let i = 0; i < nodes.length; i++) {
      const t = shown(nodes[i]);
      if (t) bits.push(t);
    }
    let text = bits.join("\n");
    if (!text) {
      const main = document.querySelector("main");
      text = main ? shown(main) : "";
    }
    return String(text || "").trim().slice(-1500);
  } catch (e) {
    return "";
  }
})();
