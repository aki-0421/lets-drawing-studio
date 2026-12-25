// Offers the download and the first steps for the computer that opened the page.
const agent = navigator.userAgent
const touch = navigator.maxTouchPoints > 1
const system = /Windows NT/.test(agent) ? "windows"
  : /Macintosh/.test(agent) && !touch ? "mac"
    : /Linux|X11/.test(agent) && !/Android/.test(agent) ? "linux" : null
const names = ["mac", "windows", "linux"]
const others = document.getElementById("others")

function choose(name) {
  for (const part of document.querySelectorAll("[data-os]")) part.hidden = part.dataset.os !== name
  for (const button of document.querySelectorAll("[data-choose]")) button.hidden = button.dataset.choose === name
  others.firstElementChild.textContent = "ほかのパソコン:"
  others.hidden = false
}

const asked = new URLSearchParams(location.search).get("os")
const start = names.includes(asked) ? asked : system
if (start) choose(start)
else {
  // On a phone the files are of no use, so the buttons only appear when asked for.
  for (const part of document.querySelectorAll("#downloads [data-os]")) part.hidden = true
  others.firstElementChild.textContent = "ダウンロード:"
  document.getElementById("phone").hidden = others.hidden = false
}

for (const button of document.querySelectorAll("[data-choose]")) button.addEventListener("click", () => choose(button.dataset.choose))

// While the file arrives, show what to do with it.
for (const link of document.querySelectorAll("#downloads a[href]"))
  link.addEventListener("click", () => setTimeout(() => document.getElementById("start").scrollIntoView(), 400))

const film = document.querySelector("video")
if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
  new IntersectionObserver(([entry]) => (entry.isIntersecting ? film.play().catch(() => {}) : film.pause()), { threshold: 0.4 }).observe(film)
