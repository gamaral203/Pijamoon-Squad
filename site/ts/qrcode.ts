/*
 * qrcode.ts — desenha um QR Code em SVG, sem biblioteca. O chat carrega este
 * arquivo só quando mostra o Pix simulado (ts/assistente.ts).
 *
 * É sempre a versão 4 do padrão (33 × 33 quadradinhos), com correção de erro
 * baixa e máscara 0: cabem 78 letras, o bastante para o texto do Pix simulado.
 */

/** Os quadradinhos do QR Code (true = escuro). */
function gerarQrCode(texto: string): boolean[][] {
  const LADO = 33;
  const DADOS = 80; // bytes de conteúdo na versão 4-L
  const CORRECAO = 20; // bytes de correção de erro
  const letras = new TextEncoder().encode(texto);
  if (letras.length > DADOS - 2) throw new Error("Texto grande demais para este QR Code.");

  // 1. conteúdo: modo "bytes" (4 bits), tamanho (8 bits), o texto e o enchimento
  const bits = [0, 1, 0, 0];
  const guardar = (byte: number) => {
    for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1);
  };
  guardar(letras.length);
  letras.forEach(guardar);
  bits.push(0, 0, 0, 0);
  for (let i = 0; bits.length < DADOS * 8; i++) guardar(i % 2 ? 0x11 : 0xec);

  // 2. correção de erro (Reed-Solomon): é o que deixa a câmera ler mesmo com falhas
  const vezes = (a: number, b: number) => {
    let r = 0;
    for (let i = 7; i >= 0; i--) r = (r << 1) ^ ((r >> 7) * 0x11d) ^ (((b >> i) & 1) * a);
    return r;
  };
  let divisor = [1];
  for (let i = 0, raiz = 1; i < CORRECAO; i++, raiz = vezes(raiz, 2)) {
    const maior = [...divisor, 0];
    divisor.forEach((d, j) => (maior[j + 1] ^= vezes(d, raiz)));
    divisor = maior;
  }
  const resto = new Array<number>(CORRECAO).fill(0);
  for (let i = 0; i < DADOS; i++) {
    const fator = parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2) ^ resto.shift()!;
    resto.push(0);
    for (let j = 0; j < CORRECAO; j++) resto[j] ^= vezes(divisor[j + 1], fator);
  }
  resto.forEach(guardar);

  // 3. partes fixas: os três cantos, o alinhamento e as linhas pontilhadas
  const grade: (boolean | undefined)[][] = Array.from({ length: LADO }, () => new Array(LADO).fill(undefined));
  const quadrado = (linha: number, coluna: number, raio: number) => {
    for (let y = -raio; y <= raio; y++)
      for (let x = -raio; x <= raio; x++) {
        const distancia = Math.max(Math.abs(x), Math.abs(y));
        if (grade[linha + y] && coluna + x >= 0 && coluna + x < LADO) grade[linha + y][coluna + x] = distancia !== 2 - (raio === 2 ? 1 : 0) && distancia !== 4;
      }
  };
  for (let i = 8; i < LADO - 8; i++) grade[6][i] = grade[i][6] = i % 2 === 0;
  quadrado(3, 3, 4);
  quadrado(3, LADO - 4, 4);
  quadrado(LADO - 4, 3, 4);
  quadrado(26, 26, 2);

  // 4. formato (correção baixa, máscara 0), escrito duas vezes; o último é sempre escuro
  const FORMATO = 0b111011111000100;
  for (let i = 0; i < 15; i++) {
    const escuro = ((FORMATO >> i) & 1) === 1;
    if (i < 8) grade[8][LADO - 1 - i] = escuro;
    else grade[LADO - 15 + i][8] = escuro;
    if (i < 6) grade[i][8] = escuro;
    else if (i < 8) grade[i + 1][8] = escuro;
    else if (i === 8) grade[8][7] = escuro;
    else grade[8][14 - i] = escuro;
  }
  grade[LADO - 8][8] = true;

  // 5. o conteúdo sobe e desce em colunas duplas, da direita para a esquerda
  let proximo = 0;
  for (let direita = LADO - 1, subindo = true; direita > 0; direita -= 2, subindo = !subindo) {
    if (direita === 6) direita--; // coluna pontilhada
    for (let i = 0; i < LADO; i++) {
      const linha = subindo ? LADO - 1 - i : i;
      for (const coluna of [direita, direita - 1]) {
        if (grade[linha][coluna] !== undefined) continue;
        const bit = bits[proximo++] ?? 0;
        grade[linha][coluna] = (bit === 1) !== ((linha + coluna) % 2 === 0); // máscara 0
      }
    }
  }
  return grade as boolean[][];
}

/** O QR Code pronto para a página, com a margem branca que a câmera precisa. */
function desenharQrCode(texto: string, descricao: string): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const grade = gerarQrCode(texto);
  const lado = grade.length + 8;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${lado} ${lado}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", descricao);
  svg.setAttribute("shape-rendering", "crispEdges");
  const fundo = document.createElementNS(NS, "rect");
  fundo.setAttribute("width", String(lado));
  fundo.setAttribute("height", String(lado));
  fundo.setAttribute("fill", "#fff");
  const pontos = document.createElementNS(NS, "path");
  pontos.setAttribute("fill", "#000");
  pontos.setAttribute("d", grade.map((linha, y) => linha.map((escuro, x) => (escuro ? `M${x + 4} ${y + 4}h1v1h-1z` : "")).join("")).join(""));
  svg.append(fundo, pontos);
  return svg;
}
