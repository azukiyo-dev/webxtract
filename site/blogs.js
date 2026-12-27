import { marked } from "./vendor/marked.esm.js";
import DOMPurify from "./vendor/purify.es.mjs";

const $ = (id) => document.getElementById(id);
const catalogView = $("catalog");
const readerView = $("reader");
const rows = $("rows");
const empty = $("empty");
const shown = $("shown");
const search = $("search");
const domain = $("domain");
const summary = $("catalog-summary");

let catalog = { articles: [], stats: {} };

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[char]));
}

function selectedId() {
  const hash = decodeURIComponent(location.hash.replace(/^#/, ""));
  return hash.startsWith("post/") ? hash.slice(5) : "";
}

function formatDate(value) {
  if (!value) return "—";
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: value.length === 10 ? "numeric" : undefined,
    year: "numeric",
    timeZone: "UTC",
  });
}

function authorsOf(post) {
  return (post.authors || []).filter(Boolean).join(", ") || "—";
}

function articleUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function renderBody(markup, url) {
  const fragment = DOMPurify.sanitize(markup, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      "article", "section", "div", "span", "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
      "a", "em", "strong", "b", "i", "u", "s", "del", "mark", "sub", "sup", "small", "q", "cite",
      "ul", "ol", "li", "dl", "dt", "dd", "pre", "code", "kbd", "blockquote", "figure", "figcaption",
      "img", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "details", "summary",
    ],
    ALLOWED_ATTR: ["href", "src", "alt", "title", "colspan", "rowspan", "start"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  for (const node of fragment.querySelectorAll("a, img")) {
    const image = node.localName === "img";
    const attr = image ? "src" : "href";
    const value = node.getAttribute(attr);
    const target = value && articleUrl(value, url);
    if (!target) {
      node.removeAttribute(attr);
      if (image) node.replaceWith(node.alt);
      continue;
    }
    if (image) {
      node.loading = "lazy";
      node.referrerPolicy = "no-referrer";
    } else {
      node.target = "_blank";
      node.rel = "noopener noreferrer";
    }
    node.setAttribute(attr, target);
  }
  return fragment;
}

function filteredPosts() {
  const query = search.value.trim().toLowerCase();
  const host = domain.value;
  return catalog.articles.filter((post) => {
    if (host && post.domain !== host) return false;
    if (!query) return true;
    const hay = [post.title, post.domain, post.source, authorsOf(post)].join(" ").toLowerCase();
    return hay.includes(query);
  });
}

function renderTable() {
  const posts = filteredPosts();
  empty.hidden = posts.length > 0;
  const total = catalog.articles.length;
  shown.hidden = posts.length === total || posts.length === 0;
  shown.textContent = `${posts.length} of ${total} posts`;
  rows.innerHTML = posts.map((post) => `
    <tr tabindex="0" data-id="${esc(post.id)}">
      <td class="title">${esc(post.title)}</td>
      <td class="domain">${esc(post.domain)}</td>
      <td>${esc(authorsOf(post))}</td>
      <td class="date">${esc(formatDate(post.publishedAt))}</td>
      <td class="num">${esc(post.wordCount ? post.wordCount.toLocaleString("en-US") : "—")}</td>
    </tr>
  `).join("");
}

function showReader(post) {
  catalogView.hidden = true;
  readerView.hidden = false;
  $("reader-title").textContent = post.title;
  $("reader-meta").textContent = [post.domain, formatDate(post.publishedAt), post.wordCount ? `${post.wordCount.toLocaleString("en-US")} words` : ""]
    .filter(Boolean)
    .join(" · ");
  $("reader-byline").textContent = authorsOf(post) === "—" ? post.source : authorsOf(post);
  $("source-link").href = post.url;
  $("back").href = "./blogs.html";
  const markup = marked.parse(post.markdown || "", { async: false });
  $("reader-body").replaceChildren(renderBody(markup, post.url));
  window.scrollTo(0, 0);
}

function showTable() {
  catalogView.hidden = false;
  readerView.hidden = true;
  renderTable();
}

function render() {
  const id = selectedId();
  const post = id && catalog.articles.find((item) => item.id === id);
  if (post) showReader(post);
  else showTable();
}

function openPost(id) {
  history.pushState(null, "", `#post/${id}`);
  render();
}

rows.addEventListener("click", (event) => {
  const row = event.target.closest("tr[data-id]");
  if (row) openPost(row.dataset.id);
});

rows.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const row = event.target.closest("tr[data-id]");
  if (!row) return;
  event.preventDefault();
  openPost(row.dataset.id);
});

search.addEventListener("input", renderTable);
domain.addEventListener("change", renderTable);
window.addEventListener("hashchange", render);

const loaded = await fetch("./blogs-catalog.json").then((res) => {
  if (!res.ok) throw new Error(`catalog HTTP ${res.status}`);
  return res.json();
}).catch((err) => {
  summary.textContent = `Could not load the catalog (${err.message}). Run node examples/eng-blogs/etl.mjs.`;
  return { articles: [], stats: {} };
});

catalog = loaded;
const domains = [...new Set(catalog.articles.map((post) => post.domain))].sort();
for (const host of domains) {
  const option = document.createElement("option");
  option.value = host;
  option.textContent = host;
  domain.append(option);
}

const stats = catalog.stats || {};
if (catalog.articles.length) {
  const generated = catalog.generatedAt
    ? new Date(catalog.generatedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
    : "";
  summary.textContent = `${catalog.articles.length.toLocaleString("en-US")} posts · ${stats.domains ?? domains.length} domains${generated ? ` · extracted ${generated}` : ""}`;
}

render();
