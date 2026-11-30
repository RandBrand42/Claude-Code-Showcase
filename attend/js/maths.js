/* ATTEND - maths.js : the architecture diagram and the side panel that explains the maths of whichever block is selected, with the
 * shapes and counts of the model that is actually built right now. */
(function (g) {
  'use strict';
  const A = g.Attend = g.Attend || {}, GPT = A.gpt;
  const n = (v) => (v >= 1e9 ? (v / 1e9).toFixed(2) + 'G' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : String(Math.round(v)));
  const fmtInt = (v) => Math.round(v).toLocaleString('en-US');
  const sh = (...a) => '<code class="shape">[' + a.join(', ') + ']</code>';

  /** The clickable stack. Each entry: { id (explanation), key (selection), title, sub, shape, depth }. */
  function blocks(s) {
    const c = s.cfg, B = s.B, T = c.ctx, C = c.dim;
    const r = [
      { id: 'tok', key: 'tok', title: 'Text to token ids', sub: s.tokenizer === 'bpe' ? 'byte-pair encoding' : 'one id per character', shape: '[B,T] ints' },
      { id: 'emb', key: 'emb', title: 'Token + position embedding', sub: 'V' + '×C table + learned positions', shape: '[B,T,C]' },
    ];
    r.push({ group: 'start', label: 'Transformer block × ' + c.layers });
    r.push({ id: 'ln', key: 'ln1', title: 'LayerNorm', sub: 'pre-norm', shape: '[B,T,C]', depth: 1 });
    r.push({ id: 'attn', key: 'attn', title: 'Causal self-attention', sub: c.heads + (c.heads === 1 ? ' head' : ' heads') + ' of ' + (C / c.heads), shape: '[B,H,T,T]', depth: 1 });
    r.push({ id: 'res', key: 'res1', title: 'Residual add', sub: 'x + attention(x)', shape: '[B,T,C]', depth: 1, small: true });
    r.push({ id: 'ln', key: 'ln2', title: 'LayerNorm', sub: 'pre-norm', shape: '[B,T,C]', depth: 1 });
    r.push({ id: 'mlp', key: 'mlp', title: 'MLP with GELU', sub: C + ' → ' + c.mlp * C + ' → ' + C, shape: '[B,T,4C]', depth: 1 });
    r.push({ id: 'res', key: 'res2', title: 'Residual add', sub: 'x + mlp(x)', shape: '[B,T,C]', depth: 1, small: true });
    r.push({ group: 'end' });
    r.push({ id: 'ln', key: 'lnf', title: 'Final LayerNorm', sub: '', shape: '[B,T,C]' });
    r.push({ id: 'head', key: 'head', title: 'Output head', sub: c.tie ? 'tied to the embedding table' : 'separate C×V matrix', shape: '[B,T,V]' });
    r.push({ id: 'loss', key: 'loss', title: 'Softmax + cross-entropy', sub: 'next-token loss', shape: 'scalar' });
    r.push({ id: 'opt', key: 'opt', title: 'AdamW update', sub: 'clip, schedule, decay', shape: 'per weight' });
    return r;
  }

  /** Parameter counts for display, from the same formulas the model uses. */
  function counts(c) {
    const C = c.dim, F = c.mlp * C;
    return { emb: c.vocab * C + c.ctx * C, ln: 2 * C, attn: 3 * C * C + 3 * C + C * C + C, mlp: C * F + F + F * C + C, head: c.tie ? 0 : C * c.vocab };
  }

  function explain(id, s) {
    const c = s.cfg, B = s.B, T = c.ctx, C = c.dim, H = c.heads, dh = C / H, V = c.vocab, F = c.mlp * C, P = counts(c);
    const hdr = (title, lead) => '<h2><span>' + title + '</span></h2><p class="lead">' + lead + '</p>';
    const eq = (...lines) => '<div class="eq">' + lines.join('<br>') + '</div>';
    const tbl = (rows) => '<table class="shapes"><tbody>' + rows.map((r) => '<tr><th>' + r[0] + '</th><td>' + r[1] + '</td></tr>').join('') + '</tbody></table>';
    const note = (t) => '<p class="note">' + t + '</p>';
    const flop = (v) => '<span class="flop">' + n(v) + ' FLOPs</span>';
    switch (id) {
      case 'tok': return hdr('Text to token ids', 'The model never sees letters, only integers. A tokenizer cuts the text into pieces and looks each one up in a vocabulary of <b>' + V + '</b> entries.') +
        tbl([['input', 'text'], ['output', 'ids ' + sh('B=' + B, 'T=' + T) + ' each in 0..' + (V - 1)], ['tokenizer', s.tokenizer === 'bpe' ? 'byte-pair encoding, ' + V + ' tokens' : 'characters, ' + V + ' ids (one is &lt;unk&gt;)']]) +
        (s.tokenizer === 'bpe' ? eq('start: 256 byte tokens', 'repeat: merge the most frequent adjacent pair into a new token') + note('BPE learns frequent chunks such as " the" or "ing" as single tokens, so the same context window covers more text. Merges are deterministic: ties go to the smaller pair.') : note('Character level keeps the vocabulary tiny, which suits a model this small, at the price of longer sequences.'));
      case 'emb': return hdr('Embedding', 'Each id selects a row of a learned table; a second learned table adds <em>where</em> in the window the token sits.') +
        eq('<i>x</i><sup>0</sup><sub>t</sub> = <i>E</i>[<i>id</i><sub>t</sub>] + <i>P</i>[<i>t</i>]') +
        tbl([['E (tokens)', sh('V=' + V, 'C=' + C) + ' = ' + fmtInt(V * C)], ['P (positions)', sh('ctx=' + T, 'C=' + C) + ' = ' + fmtInt(T * C)], ['output x⁰', sh('B=' + B, 'T=' + T, 'C=' + C)], ['parameters', fmtInt(P.emb)]]) +
        note('The backward pass is a <b>scatter-add</b>: the gradient of every position is added into the row of the token that was looked up. Open the Embeddings tab to see E after training.');
      case 'ln': return hdr('Layer normalisation', 'Rescales every token vector to zero mean and unit variance before each sub-layer, then applies a learned gain and shift. It keeps activations in a range where gradients behave.') +
        eq('<i>μ</i> = mean<sub>C</sub>(<i>x</i>),   <i>σ</i><sup>2</sup> = var<sub>C</sub>(<i>x</i>)', '<i>y</i> = <i>γ</i> ⊙ (<i>x</i> − <i>μ</i>) / √(<i>σ</i><sup>2</sup> + 10<sup>−5</sup>) + <i>β</i>') +
        tbl([['input / output', sh('B=' + B, 'T=' + T, 'C=' + C)], ['γ, β', sh('C=' + C) + ' each'], ['parameters', fmtInt(P.ln) + ' per norm, ' + fmtInt(P.ln * (2 * c.layers + 1)) + ' in all']]) +
        note('<b>Pre-LN</b> (norm before the sub-layer, as in GPT-2) trains more stably than norm-after, so no warm-up tricks are needed at this scale.');
      case 'attn': return hdr('Causal self-attention', 'Every token asks a question (query), every earlier token advertises what it holds (key) and what it would pass on (value). The answer is a weighted average of values.') +
        eq('[<i>Q</i> | <i>K</i> | <i>V</i>] = <i>LN</i>(<i>x</i>) <i>W</i><sub>qkv</sub> + <i>b</i>', '<i>S</i><sub>h</sub> = <i>Q</i><sub>h</sub> <i>K</i><sub>h</sub><sup>T</sup> / √<i>d</i><sub>h</sub>  +  mask  (−∞ where key &gt; query)', '<i>A</i><sub>h</sub> = softmax(<i>S</i><sub>h</sub>),    <i>O</i><sub>h</sub> = <i>A</i><sub>h</sub> <i>V</i><sub>h</sub>', '<i>y</i> = concat<sub>h</sub>(<i>O</i><sub>h</sub>) <i>W</i><sub>o</sub> + <i>b</i><sub>o</sub>') +
        tbl([['qkv', sh('B=' + B, 'T=' + T, '3C=' + 3 * C)], ['per head Q,K,V', sh('B', 'T=' + T, 'd=' + dh) + ' × ' + H], ['scores / weights', sh('B=' + B, 'H=' + H, 'T=' + T, 'T=' + T)], ['output', sh('B=' + B, 'T=' + T, 'C=' + C)], ['parameters', fmtInt(P.attn)], ['cost per step', flop(3 * B * T * (2 * (3 * C * C + C * C) + 2 * C * (T + 1)))]]) +
        note('The mask is why causality holds: position <i>i</i> can only mix positions ≤ <i>i</i>, so a model trained to predict the next token cannot peek. The Attention tab draws <i>A</i> for each head.');
      case 'res': return hdr('Residual connection', 'The block adds its output to its input instead of replacing it.') +
        eq('<i>x</i> ← <i>x</i> + Sublayer(LN(<i>x</i>))') +
        tbl([['shape', sh('B=' + B, 'T=' + T, 'C=' + C)], ['parameters', '0'], ['gradient', '∂L/∂x = ∂L/∂x′ (1 + ∂Sublayer/∂x)']]) +
        note('The "1 +" in the gradient is a clean highway from the loss back to the embeddings. It is what lets ' + c.layers + ' stacked blocks (or 96 of them) train at all.');
      case 'mlp': return hdr('Feed-forward block (MLP)', 'A per-token two-layer network that widens to ' + c.mlp + '× the model width, bends with a GELU, and narrows again. Attention moves information between tokens; this transforms it within each token.') +
        eq('<i>h</i> = GELU(<i>LN</i>(<i>x</i>) <i>W</i><sub>1</sub> + <i>b</i><sub>1</sub>)', '<i>y</i> = <i>h</i> <i>W</i><sub>2</sub> + <i>b</i><sub>2</sub>', 'GELU(<i>u</i>) = ½<i>u</i>(1 + tanh(√(2/π)(<i>u</i> + 0.044715<i>u</i><sup>3</sup>)))') +
        tbl([['W₁', sh('C=' + C, '4C=' + F)], ['hidden h', sh('B=' + B, 'T=' + T, '4C=' + F)], ['W₂', sh('4C=' + F, 'C=' + C)], ['parameters', fmtInt(P.mlp)], ['cost per step', flop(3 * B * T * 2 * 2 * C * F)]]) +
        note('Most of the parameters of a transformer live here: ' + Math.round(100 * P.mlp / (P.mlp + P.attn)) + '% of each block in this model.');
      case 'head': return hdr('Output head', 'The final token vectors are turned into one score (logit) per vocabulary entry.') +
        eq('<i>z</i> = LN(<i>x</i>) ' + (c.tie ? '<i>E</i><sup>T</sup>' : '<i>W</i><sub>head</sub>')) +
        tbl([['logits z', sh('B=' + B, 'T=' + T, 'V=' + V)], ['weights', c.tie ? 'shared with E (tied): 0 extra' : sh('C=' + C, 'V=' + V) + ' = ' + fmtInt(P.head)], ['cost per step', flop(3 * B * T * 2 * C * V)]]) +
        note(c.tie ? 'Tying means the table that reads tokens in also writes them out: a token whose vector is close to the final state gets a high score.' : 'Untied: a separate matrix maps states to scores, which costs C×V more parameters.');
      case 'loss': return hdr('Softmax and cross-entropy', 'Scores become probabilities; the loss is how surprised the model was by the true next token.') +
        eq('<i>p</i> = softmax(<i>z</i>),     L = −(1/N) Σ<sub>t</sub> log <i>p</i><sub>t</sub>[<i>target</i><sub>t</sub>]', '∂L/∂<i>z</i> = (<i>p</i> − onehot(<i>target</i>)) / N') +
        tbl([['N', fmtInt(B * T) + ' = B×T predictions per step'], ['random guessing', 'ln V = ' + Math.log(V).toFixed(3)], ['bigram baseline', s.base ? s.base.bigram.toFixed(3) : '-'], ['unigram baseline', s.base ? s.base.unigram.toFixed(3) : '-']]) +
        note('Softmax subtracts the largest logit first, so even logits of 10<sup>4</sup> cannot overflow. The two dashed baselines in the loss chart are models that only count tokens or token pairs: beating them means the transformer learned something about context.');
      case 'opt': return hdr('AdamW and the schedule', 'Gradient descent with a per-weight step size, decoupled weight decay, a global gradient-norm clip and a warm-up then cosine learning-rate schedule.') +
        eq('<i>m</i> ← β<sub>1</sub><i>m</i> + (1−β<sub>1</sub>)<i>g</i>,   <i>v</i> ← β<sub>2</sub><i>v</i> + (1−β<sub>2</sub>)<i>g</i><sup>2</sup>', 'θ ← θ − η ( <i>m̂</i> / (√<i>v̂</i> + ε) + λθ )', 'g ← g · min(1, c / ‖g‖)') +
        tbl([['learning rate η', s.lr !== undefined ? Number(s.lr).toPrecision(2) : '-'], ['last gradient norm ‖g‖', s.gradNorm ? s.gradNorm.toFixed(3) : '-'], ['optimiser memory', n(s.params * 2 * 4) + 'B (m and v)'], ['step', fmtInt(s.step || 0)]]) +
        note('Weight decay λ is applied to the weight matrices only, not to biases or norm gains, and it is decoupled from the gradient (the "W" in AdamW).');
      default: return '';
    }
  }

  A.maths = { blocks, explain, counts, n, fmtInt };
})(typeof self !== 'undefined' ? self : this);
