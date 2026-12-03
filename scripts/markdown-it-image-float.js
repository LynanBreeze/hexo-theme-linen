hexo.extend.filter.register(
  "before_post_render",
  function (data) {
    try {
      const CSS_LENGTH_RE = /^\d+(?:\.\d+)?(?:px|%|rem|em|vw|ch)$/i;

      const isValidCssLength = (value = "") => CSS_LENGTH_RE.test(String(value).trim());

      const renderMarkdownLine = (line) =>
        hexo.render
          .renderSync({
            text: line,
            engine: "markdown",
          })
          .replace(/<p>/g, "")
          .replace(/<\/p>/g, "")
          .replace(/<br\s*\/?>/gi, "")
          .trim();

      const isMediaLine = (line) => {
        const trimmed = String(line || "").trim();
        if (!trimmed) return false;
        return (
          /^!\[[^\]]*\]\([^)]+\)$/.test(trimmed) ||
          /^\[!\[[^\]]*\]\([^)]+\)\]\([^)]+\)$/.test(trimmed) ||
          /^<(?:img|iframe|video|picture)\b/i.test(trimmed)
        );
      };

      const parseHeaderArgs = (rawArgs = "") => {
        const tokens = String(rawArgs || "")
          .trim()
          .split(/\s+/)
          .filter(Boolean);

        let position = "left";
        let width = "";
        let maxWidth = "";
        let mobileWidth = "";

        for (const token of tokens) {
          const lower = token.toLowerCase();
          if (lower === "left" || lower === "right") {
            position = lower;
            continue;
          }

          const kvMatch = token.match(
            /^(width|w|max-width|maxwidth|max|mobile-width|mobilewidth|m-width|mw)=(.+)$/i,
          );
          if (kvMatch) {
            const key = kvMatch[1].toLowerCase();
            const val = kvMatch[2].trim();
            if (!isValidCssLength(val)) continue;
            if (key === "width" || key === "w") {
              width = val;
            } else if (
              key === "mobile-width" ||
              key === "mobilewidth" ||
              key === "m-width" ||
              key === "mw"
            ) {
              mobileWidth = val;
            } else {
              maxWidth = val;
            }
            continue;
          }

          if (isValidCssLength(token)) {
            if (!width) {
              width = token;
            } else if (!maxWidth) {
              maxWidth = token;
            }
          }
        }

        return { position, width, maxWidth, mobileWidth };
      };

      // Collapse blank lines outside <pre> so CommonMark / marked keeps the outer <div> intact.
      const compactHtmlBlock = (html) => {
        const parts = String(html || "").split(/(<pre\b[\s\S]*?<\/pre>)/gi);
        return parts
          .map((part, idx) =>
            idx % 2 === 1 ? part : part.replace(/\r?\n[ \t]*\r?\n+/g, "\n"),
          )
          .join("")
          .trim();
      };

      const transformOutsideCodeFences = (source, transformer) => {
        const lines = String(source || "").split("\n");
        const out = [];
        let buffer = [];
        let inFence = false;
        let fenceChar = "";
        let fenceLen = 0;

        const flushBuffer = () => {
          if (!buffer.length) return;
          out.push(transformer(buffer.join("\n")));
          buffer = [];
        };

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const cleanLine = line.replace(/\r$/, "");
          if (!inFence) {
            const openMatch = cleanLine.match(/^(?:[ \t]*>[ \t]?)*[ \t]*(`{3,}|~{3,})(.*)$/);
            if (openMatch && !(openMatch[1][0] === "`" && openMatch[2].includes("`"))) {
              flushBuffer();
              inFence = true;
              fenceChar = openMatch[1][0];
              fenceLen = openMatch[1].length;
              out.push(line);
              continue;
            }
            buffer.push(line);
          } else {
            out.push(line);
            const closeRe = new RegExp(
              `^(?:[ \\t]*>[ \\t]?)*[ \\t]*\\${fenceChar}{${fenceLen},}[ \\t]*$`,
            );
            if (closeRe.test(cleanLine)) {
              inFence = false;
              fenceChar = "";
              fenceLen = 0;
            }
          }
        }
        flushBuffer();
        return out.join("\n");
      };

      const formattedContent = transformOutsideCodeFences(data.content, (chunk) =>
        chunk.replace(
          /^[ \t]*:::image-float([^\r\n]*)\r?\n([\s\S]*?)^[ \t]*:::[ \t]*$/gm,
          (match, rawArgs, content) => {
            const { position, width, maxWidth, mobileWidth } = parseHeaderArgs(rawArgs);
            const rawLines = content.split(/\r?\n/);

            const segments = [];
            let currentMedia = [];
            let currentProse = [];
            let hasMedia = false;
            let hasProse = false;

            const flushMedia = () => {
              if (!currentMedia.length) return;
              hasMedia = true;
              segments.push({ type: "media", items: currentMedia });
              currentMedia = [];
            };

            const flushProse = () => {
              const proseText = currentProse.join("\n").trim();
              currentProse = [];
              if (!proseText) return;
              hasProse = true;
              segments.push({ type: "prose", text: proseText });
            };

            for (let i = 0; i < rawLines.length; i++) {
              const line = rawLines[i];
              const trimmed = line.trim();

              if (!trimmed) {
                if (currentMedia.length) {
                  flushMedia();
                } else {
                  currentProse.push(line);
                }
                continue;
              }

              if (isMediaLine(trimmed)) {
                const rendered = renderMarkdownLine(trimmed);
                if (/<img|<iframe|<video|<picture/i.test(rendered)) {
                  flushProse();
                  currentMedia.push(`<span class="image-float-item">${rendered}</span>`);
                  continue;
                }
              }

              flushMedia();
              currentProse.push(line);
            }

            flushMedia();
            flushProse();

            if (!hasMedia) {
              return match;
            }

            const styleVars = [];
            if (width) styleVars.push(`--float-width: ${width}`);
            if (maxWidth) styleVars.push(`--float-max-width: ${maxWidth}`);
            if (mobileWidth) styleVars.push(`--float-mobile-width: ${mobileWidth}`);
            const styleAttr = styleVars.length ? ` style="${styleVars.join("; ")};"` : "";

            const extraClasses = [];
            if (mobileWidth) {
              extraClasses.push("has-mobile-width");
              if (mobileWidth === "100%") {
                extraClasses.push("is-mobile-full");
              }
            }
            const extraClassStr = extraClasses.length ? ` ${extraClasses.join(" ")}` : "";

            if (!hasProse && segments.length === 1 && segments[0].type === "media") {
              return `<div class="image-float-media is-standalone is-${position}${extraClassStr}"${styleAttr}>${segments[0].items.join("")}</div>`;
            }

            const innerHtml = segments
              .map((seg) => {
                if (seg.type === "media") {
                  return `<div class="image-float-media">${seg.items.join("")}</div>`;
                }
                return compactHtmlBlock(
                  hexo.render.renderSync({
                    text: seg.text,
                    engine: "markdown",
                  }),
                );
              })
              .join("\n");

            return `<div class="image-float is-${position}${extraClassStr}"${styleAttr}>${innerHtml}</div>`;
          },
        ),
      );

      data.content = formattedContent;
    } catch (error) {
      console.log(error);
    }
  },
  1,
);
