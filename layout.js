/* Shared by the editor and server-side command generator. */
(function (root) {
  function barFrame(layer, value) {
    if (value >= layer.max) return layer.frames.length - 1;
    if (value <= layer.min) return 0;
    if (layer.step === undefined) {
      return Math.floor((value - layer.min) / (layer.max - layer.min) * (layer.frames.length - 1));
    }
    return Math.floor((value - layer.min) * 100 / ((layer.max - layer.min) * layer.step));
  }

  function unicodeLabel(code) {
    return 'U+' + code.toString(16).toUpperCase().padStart(4, '0');
  }

  function barCodeOffset(percent) {
    return parseInt(String(percent), 16);
  }

  function activeGlyphs(layer, values) {
    const supplied = Object.hasOwn(values, layer.key) ? values[layer.key] : undefined;
    const value = Number.isSafeInteger(supplied) ? supplied : layer.fallback;
    if (layer.type === 'bar') {
      return layer.frames[barFrame(layer, value)];
    }
    if (layer.type !== 'live') return layer.glyphs;
    const glyphs = Array.from(layer.prefix + value + layer.suffix, c => layer.characters[c]);
    const width = glyphs.reduce((sum, glyph) => sum + glyph.advance, 0);
    const gap = layer.width - Math.max(0, width - 1);
    const offset = layer.align === 'right' ? gap : layer.align === 'center' ? Math.floor(gap / 2) : 0;
    let x = offset;
    return glyphs.map(glyph => {
      const placed = glyph.tiles.map(tile => ({ ...tile, x: tile.x + x }));
      x += glyph.advance;
      return placed;
    }).flat();
  }

  function place(layout, values = {}) {
    return layout.layers.flatMap(layer => activeGlyphs(layer, values).map(glyph => ({
      ...glyph, x: glyph.x + layer.x
    })));
  }

  function spacerCode(advance) {
    return String.fromCodePoint(0xF000 + (advance < 0 ? 16 : 0) + Math.log2(Math.abs(advance)));
  }

  function spacerAdvance(code) {
    const index = code - 0xF000;
    if (index < 0 || index >= 32) return undefined;
    return (index < 16 ? 1 : -1) * 2 ** (index % 16);
  }

  function spacing(advance) {
    let result = '';
    const direction = Math.sign(advance);
    let remaining = Math.abs(advance);
    while (remaining) {
      const step = Math.min(32768, 2 ** Math.floor(Math.log2(remaining)));
      result += spacerCode(direction * step);
      remaining -= step;
    }
    return result;
  }

  function component(layout, values) {
    let cursor = -Math.floor(layout.advance / 2);
    let text = '';
    for (const glyph of place(layout, values)) {
      text += spacing(glyph.x - cursor) + glyph.char;
      cursor = glyph.x + glyph.advance;
    }
    text += spacing(Math.ceil(layout.advance / 2) - cursor);
    return { text, font: layout.font, shadow_color: 0 };
  }

  function command(layout, values = {}, target = '@s') {
    const encoded = JSON.stringify(component(layout, values)).replace(/[^\x00-\x7f]/gu, char => {
      const code = char.codePointAt(0);
      const hex = code.toString(16).toUpperCase();
      return code <= 0xFFFF ? '\\u' + hex.padStart(4, '0') : '\\U' + hex.padStart(8, '0');
    });
    return '/title ' + target + ' actionbar ' + encoded;
  }

  function javaString(text) {
    // Java Unicode escapes represent individual UTF-16 code units.
    return JSON.stringify(text).replace(/[^\x00-\x7f]/g, unit =>
      '\\u' + unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
  }

  function glyphRun(glyphs, advance = 0) {
    let cursor = 0;
    let text = '';
    for (const glyph of glyphs) {
      text += spacing(glyph.x - cursor) + glyph.char;
      cursor = glyph.x + glyph.advance;
    }
    return javaString(text + spacing(advance - cursor));
  }

  function javaValueName(label) {
    const keywords = /^(?:abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|package|private|protected|public|return|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|void|volatile|while|true|false|null|_|message)$/;
    const [first = 'value', ...words] = label.match(/[A-Za-z0-9$]+/g) ?? [];
    const head = first === first.toUpperCase() ? first.toLowerCase() : first[0].toLowerCase() + first.slice(1);
    const name = head + words.map(word => word[0].toUpperCase() + word.slice(1)).join('');
    return /^[A-Za-z_$]/.test(name) && !name.startsWith('$hud') && !keywords.test(name) ? name : 'hud_' + name;
  }

  function javaBar(layer, value) {
    const last = layer.frames.length - 1;
    const offset = `((double) ${value} - ${layer.min}L)`;
    const range = `((double) ${layer.max}L - ${layer.min}L)`;
    const frame = layer.step === undefined ? `${offset} / ${range} * ${last}`
      : `${offset} * 100 / (${range} * ${layer.step})`;
    const index = `${value} <= ${layer.min}L ? 0 : ${value} >= ${layer.max}L ? ${last} : (int) (${frame})`;
    const base = layer.emptyUnicode?.first;
    const first = layer.frames[0][0];
    if (layer.step !== undefined && first && layer.frames.every(([glyph, ...rest], i) =>
      glyph && !rest.length && glyph.x === first.x && glyph.advance === first.advance &&
      glyph.char.codePointAt(0) === base + barCodeOffset(Math.min(100, i * layer.step)))) {
      const percent = layer.min === 0 && layer.max === 100 && layer.step === 1
        ? `Math.clamp(${value}, 0, 100)`
        : `Math.min(100, (${index}) * ${layer.step})`;
      return [spacing(first.x) && javaString(spacing(first.x)),
        `Character.toString(0x${base.toString(16).toUpperCase()} + Integer.parseInt(String.valueOf(${percent}), 16))`,
        javaString(spacing(-first.x - first.advance))].filter(Boolean).join('\n+ ');
    }
    return `new String[]{\n    ${layer.frames.map(glyphs => glyphRun(glyphs)).join(',\n    ')}\n}[${index}]`;
  }

  function javaLive(layer, value) {
    const cases = Object.entries(layer.characters).map(([char, glyph]) =>
      `case ${char.codePointAt(0)} -> java.util.Map.entry(${glyphRun(glyph.tiles, glyph.advance)}, ${glyph.advance});`);
    const offset = layer.align === 'right' ? '$hudGap' : layer.align === 'center' ? 'Math.floorDiv($hudGap, 2)' : '0';
    return [
      '((java.util.function.Function<String, String>) $hudText -> {',
      '    var $hudGlyphs = $hudText.codePoints().mapToObj($hudCode -> switch ($hudCode) {',
      ...cases.map(line => '        ' + line),
      '        default -> throw new IllegalArgumentException();',
      '    }).toList();',
      '    int $hudAdvance = $hudGlyphs.stream().mapToInt(java.util.Map.Entry::getValue).sum();',
      `    int $hudGap = ${layer.width} - Math.max(0, $hudAdvance - 1);`,
      `    int $hudOffset = ${offset};`,
      '    java.util.function.IntFunction<String> $hudSpace = $hudDistance -> {',
      '        var $hudResult = new StringBuilder();',
      '        int $hudBase = $hudDistance < 0 ? 0xF010 : 0xF000;',
      '        for (int $hudRemaining = Math.abs($hudDistance); $hudRemaining > 0;) {',
      '            int $hudStep = Math.min(32768, Integer.highestOneBit($hudRemaining));',
      '            $hudResult.append((char) ($hudBase + Integer.numberOfTrailingZeros($hudStep)));',
      '            $hudRemaining -= $hudStep;',
      '        }',
      '        return $hudResult.toString();',
      '    };',
      '    return $hudSpace.apply($hudOffset)',
      '        + $hudGlyphs.stream().map(java.util.Map.Entry::getKey).collect(java.util.stream.Collectors.joining())',
      '        + $hudSpace.apply(-$hudOffset - $hudAdvance);',
      `}).apply(${javaString(layer.prefix)} + ${value} + ${javaString(layer.suffix)})`
    ].join('\n');
  }

  function spigotCode(layout) {
    const parts = [];
    const valueNames = new Map(layout.layers.filter(layer => layer.type === 'bar' || layer.type === 'live')
      .map(layer => [layer, javaValueName(layer.name || layer.key)]));
    const reservedNames = new Set(valueNames.values());
    const usedNames = new Set();
    for (const [layer, base] of valueNames) {
      let name = base;
      if (usedNames.has(name)) {
        let suffix = 2;
        do { name = base + suffix++; } while (reservedNames.has(name) || usedNames.has(name));
      }
      usedNames.add(name);
      valueNames.set(layer, name);
    }
    let origin = -Math.floor(layout.advance / 2);
    function moveTo(x) {
      if (x !== origin) parts.push(javaString(spacing(x - origin)));
      origin = x;
    }
    layout.layers.forEach(layer => {
      moveTo(layer.x);
      if (layer.type === 'bar') parts.push(javaBar(layer, valueNames.get(layer)));
      else if (layer.type === 'live') parts.push(javaLive(layer, valueNames.get(layer)));
      else if (layer.glyphs.length) parts.push(glyphRun(layer.glyphs));
    });
    moveTo(Math.ceil(layout.advance / 2));
    if (!parts.length) return 'String message = "";';
    const expression = parts.join('\n+ ').replaceAll('\n', '\n    ');
    return 'String message =\n    ' + expression + ';';
  }

  const api = { place, component, spacerCode, spacerAdvance, command, spigotCode, barFrame, barCodeOffset, unicodeLabel };
  if (typeof module === 'object') module.exports = api;
  else root.FontUI = api;
})(globalThis);
