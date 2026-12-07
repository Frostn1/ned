const hero = document.querySelector(".hero");
const header = document.querySelector(".top");
const onScroll = () => header.classList.toggle("dark", scrollY > hero.offsetHeight - header.offsetHeight);
addEventListener("scroll", onScroll, { passive: true });
onScroll();

if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  const targets = document.querySelectorAll(".sec-head, .shot, .how li, .steps li, .limits li");
  const seen = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("in");
      seen.unobserve(entry.target);
    }
  }, { threshold: 0.15, rootMargin: "0px 0px -8% 0px" });
  targets.forEach(el => {
    el.classList.add("reveal");
    el.style.transitionDelay = `${[...el.parentElement.children].indexOf(el) % 4 * 90}ms`;
    seen.observe(el);
  });
}
