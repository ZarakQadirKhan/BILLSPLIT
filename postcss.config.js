// Map legacy literal CSS colors onto shared night surfaces and foregrounds.
// Keep the original value as the fallback in light mode. Images are untouched.
function night(value, prop) {
  const hex =
    value === "white" ? "fff" : value === "black" ? "000" : value.slice(1);
  const [r, g, b] = (
    hex.length === 3 ? hex.split("").map((c) => c + c) : hex.match(/../g)
  ).map((x) => parseInt(x, 16));
  const light = 0.3 * r + 0.6 * g + 0.1 * b;
  const red = r > g + 30 && r > b + 20,
    green = g > r + 16 && g > b,
    blue = b > r + 18;
  if (prop.includes("border") || prop === "--border") return "#58516f";
  if (prop.startsWith("background")) {
    if (light < 138) return value;
    return red
      ? "#492834"
      : green
        ? "#183d38"
        : blue
          ? "#352c56"
          : r > b + 14
            ? "#442e2b"
            : light > 250
              ? "#232137"
              : "#1a192d";
  }
  return red
    ? "#ffadb9"
    : green
      ? "#92e8c6"
      : blue
        ? "#c4b9ff"
        : light > 85 && light < 200
          ? "#c6c2d9"
          : "#f5f1ff";
}
export default {
  plugins: [
    {
      postcssPlugin: "paisay-night-colors",
      Once(root) {
        if (!root.source.input.file?.includes("/src/")) return;
        const tokens = new Map();
        root.walkDecls((d) => {
          if (
            !/^(color|background.*|border.*|--muted|--border|--green|--lime)$/.test(
              d.prop,
            ) ||
            d.parent.selector?.includes("data-theme") ||
            d.value.includes("url(")
          )
            return;
          d.value = d.value.replace(
            /#[\da-f]{6}\b|#[\da-f]{3}\b|\bwhite\b|\bblack\b/gi,
            (value) => {
              const dark = night(value.toLowerCase(), d.prop);
              if (dark === value) return value;
              const token = "--night-" + dark.slice(1);
              tokens.set(token, dark);
              return "var(" + token + "," + value + ")";
            },
          );
        });
        if (tokens.size)
          root.append({
            selector: "html[data-theme=dark]",
            nodes: [...tokens].map(([prop, value]) => ({
              prop,
              value,
              source: root.source,
            })),
          });
      },
    },
  ],
};
