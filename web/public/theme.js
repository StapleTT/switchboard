// Runs before first paint so the page never flashes the wrong theme.
(function () {
  var t;
  var entry = "blocked";
  try {
    t = localStorage.getItem("theme");
  } catch (_) {}
  try {
    if (window.frameElement && window.frameElement.hasAttribute("data-switchboard-app")) {
      entry = window.frameElement.getAttribute("data-switchboard-entry") === "app" ? "app" : "blocked";
    }
  } catch (_) {}
  document.documentElement.dataset.entry = entry;
  if (t !== "light" && t !== "dark") t = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.dataset.theme = t;
})();
