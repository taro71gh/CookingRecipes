import * as store from './store.js';

const main = document.querySelector('main');
const syncButton = document.querySelector('#sync');

let recipes = [];
let filter = { text: '', tag: '', favorite: false };
let formDirty = false;

// ---------- 小道具 ----------

// 文字列は必ずテキストとして挿入されるので、レシピの内容がHTMLとして解釈されることはない
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

function toast(message) {
  const el = document.querySelector('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 4000);
}

// 失敗を握りつぶさず画面に出す
const guard = (fn) => async (event) => {
  try {
    await fn(event);
  } catch (e) {
    console.error(e);
    toast(e.message || '失敗しました');
  }
};

// ひらがな/カタカナ、全角/半角を区別せずに検索する
const fold = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};
const formatDate = (iso) => iso.replaceAll('-', '/');
const lastCooked = (r) => r.cooked.reduce((max, c) => (c.date > max ? c.date : max), '');

const photoUrls = new Map();
function photoEl(id, alt) {
  const img = h('img', { alt });
  (async () => {
    if (!photoUrls.has(id)) {
      const blob = await store.getPhoto(id);
      if (!blob) throw new Error('no photo');
      photoUrls.set(id, URL.createObjectURL(blob));
    }
    img.src = photoUrls.get(id);
  })().catch(() => img.replaceWith(h('span', { class: 'nophoto' }, '写真を読み込めません')));
  return img;
}

async function reload() {
  recipes = (await store.getRecipes()).sort((a, b) => b.createdAt - a.createdAt);
}

// ---------- 一覧 ----------

function listView() {
  const results = h('div');
  const tags = [...new Set(recipes.flatMap((r) => r.tags))].sort((a, b) => a.localeCompare(b, 'ja'));
  if (!tags.includes(filter.tag)) filter.tag = '';

  const chips = h('div', { class: 'chips' });
  const chip = (label, active, onclick) =>
    h('button', { type: 'button', class: 'chip', 'aria-pressed': String(active), onclick }, label);

  function update() {
    chips.replaceChildren(
      chip('★ お気に入り', filter.favorite, () => {
        filter.favorite = !filter.favorite;
        update();
      }),
      ...tags.map((t) =>
        chip(t, filter.tag === t, () => {
          filter.tag = filter.tag === t ? '' : t;
          update();
        }),
      ),
    );
    const words = fold(filter.text).split(/\s+/).filter(Boolean);
    const hits = recipes.filter((r) => {
      if (filter.favorite && !r.favorite) return false;
      if (filter.tag && !r.tags.includes(filter.tag)) return false;
      const text = fold([r.title, r.memo, ...r.tags, ...r.ingredients.map((i) => i.name)].join('\n'));
      return words.every((w) => text.includes(w));
    });
    results.replaceChildren(
      hits.length
        ? h('ul', { class: 'cards' }, hits.map(card))
        : h('p', { class: 'empty' }, '条件に合うレシピがありません。'),
    );
  }

  if (!recipes.length) {
    return h(
      'section',
      { class: 'welcome' },
      h('h1', {}, 'まだレシピがありません'),
      h('p', {}, '最近作ったものから書いてみましょう。料理名だけでも保存できます。'),
      h('a', { class: 'button primary', href: '#/new' }, 'レシピを書く'),
      !store.getConfig() &&
        h('p', { class: 'hint' }, '別の端末で書いたレシピを使うには、', h('a', { href: '#/settings' }, '同期を設定'), 'してください。'),
    );
  }

  update();
  return h(
    'section',
    {},
    h('input', {
      type: 'search',
      class: 'search',
      placeholder: '料理名・材料で探す',
      'aria-label': '料理名・材料で探す',
      value: filter.text,
      oninput: (e) => {
        filter.text = e.target.value;
        update();
      },
    }),
    chips,
    results,
  );
}

function card(r) {
  const last = lastCooked(r);
  const meta = [r.time, last && `${formatDate(last)} に作った`].filter(Boolean).join(' ・ ');
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'card', href: `#/r/${r.id}` },
      h('div', { class: 'thumb' }, r.photo ? photoEl(r.photo, '') : h('span', { 'aria-hidden': 'true' }, [...r.title][0])),
      h(
        'div',
        { class: 'card-body' },
        h('h2', {}, r.favorite && h('span', { class: 'star', title: 'お気に入り' }, '★ '), r.title),
        meta && h('p', {}, meta),
      ),
    ),
  );
}

// ---------- 詳細 ----------

let wakeLock = null;
const releaseWakeLock = () => {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
};

function detailView(id) {
  const r = recipes.find((x) => x.id === id);
  if (!r) return notFound();

  const change = (patch) =>
    guard(async () => {
      await store.saveRecipe({ ...r, ...patch() });
      await render();
    });

  const facts = [r.servings, r.time].filter(Boolean).join(' ・ ');
  const isUrl = /^https?:\/\//i.test(r.source);

  const awake = h('input', {
    type: 'checkbox',
    onchange: guard(async (e) => {
      if (!e.target.checked) return releaseWakeLock();
      try {
        const lock = await navigator.wakeLock.request('screen');
        wakeLock = lock;
        lock.addEventListener('release', () => (awake.checked = false));
      } catch {
        e.target.checked = false;
        toast('画面を点灯したままにできませんでした');
      }
    }),
  });

  const date = h('input', { type: 'date', value: today(), required: true, 'aria-label': '作った日' });
  const note = h('input', { type: 'text', placeholder: 'ひとこと(例: 塩は少なめでよかった)', 'aria-label': 'ひとこと' });

  return h(
    'article',
    { class: 'detail' },
    h('a', { class: 'back', href: '#/' }, '← 一覧'),
    r.photo && h('div', { class: 'hero' }, photoEl(r.photo, r.title)),
    h(
      'header',
      { class: 'detail-head' },
      h('h1', {}, r.title),
      h(
        'button',
        {
          type: 'button',
          class: 'fav',
          'aria-pressed': String(r.favorite),
          'aria-label': 'お気に入り',
          onclick: change(() => ({ favorite: !r.favorite })),
        },
        r.favorite ? '★' : '☆',
      ),
    ),
    facts && h('p', { class: 'facts' }, facts),
    r.tags.length > 0 &&
      h(
        'div',
        { class: 'chips' },
        r.tags.map((t) =>
          h('a', { class: 'chip', href: '#/', onclick: () => (filter = { text: '', tag: t, favorite: false }) }, t),
        ),
      ),
    'wakeLock' in navigator && h('label', { class: 'awake' }, awake, '調理中は画面を消さない'),
    h(
      'div',
      { class: 'columns' },
      r.ingredients.length > 0 &&
        h(
          'section',
          {},
          h('h2', {}, '材料'),
          h(
            'ul',
            { class: 'ingredients' },
            r.ingredients.map((i) =>
              h('li', {}, h('label', {}, h('input', { type: 'checkbox' }), h('span', {}, i.name), h('span', { class: 'amount' }, i.amount))),
            ),
          ),
        ),
      r.steps.length > 0 &&
        h('section', {}, h('h2', {}, '作り方'), h('ol', { class: 'steps' }, r.steps.map((s) => h('li', {}, s)))),
    ),
    r.memo && h('section', {}, h('h2', {}, 'メモ'), h('p', { class: 'memo' }, r.memo)),
    r.source &&
      h(
        'p',
        { class: 'source' },
        '参考: ',
        isUrl ? h('a', { href: r.source, target: '_blank', rel: 'noopener noreferrer' }, r.source) : r.source,
      ),
    h(
      'section',
      {},
      h('h2', {}, '作った記録'),
      h(
        'form',
        {
          class: 'cooked-form',
          onsubmit: (e) => {
            e.preventDefault();
            change(() => ({ cooked: [...r.cooked, { date: date.value, note: note.value.trim() }] }))();
          },
        },
        date,
        note,
        h('button', { class: 'button' }, '記録する'),
      ),
      h(
        'ul',
        { class: 'cooked' },
        [...r.cooked]
          .sort((a, b) => (a.date < b.date ? 1 : -1))
          .map((c) =>
            h(
              'li',
              {},
              h('time', {}, formatDate(c.date)),
              h('span', {}, c.note),
              h(
                'button',
                {
                  type: 'button',
                  class: 'remove',
                  'aria-label': `${formatDate(c.date)} の記録を消す`,
                  onclick: () => confirm('この記録を消しますか?') && change(() => ({ cooked: r.cooked.filter((x) => x !== c) }))(),
                },
                '×',
              ),
            ),
          ),
      ),
    ),
    h(
      'div',
      { class: 'actions' },
      h('a', { class: 'button primary', href: `#/edit/${r.id}` }, '編集する'),
      h(
        'button',
        {
          type: 'button',
          class: 'button danger',
          onclick: guard(async () => {
            if (!confirm(`「${r.title}」を削除しますか?`)) return;
            await store.deleteRecipe(r);
            location.replace('#/');
            toast('削除しました');
          }),
        },
        '削除する',
      ),
    ),
  );
}

// ---------- 編集 ----------

// 貼り付けた「玉ねぎ 1個」のような行を、最後の空白で材料名と分量に分ける
function parseIngredients(text) {
  return lines(text).map((line) => {
    const m = line.match(/^(.*\S)\s+(\S+)$/);
    return m ? { name: m[1], amount: m[2] } : { name: line, amount: '' };
  });
}
const lines = (text) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

const UNITS_BEFORE = ['大さじ', '小さじ', 'カップ']; // 「大さじ2」のように数字の前につく
const UNITS_AFTER = ['g', 'kg', 'ml', 'L', 'cc', '個', '本', '枚', '片', 'かけ', '切れ', '束', '袋', 'パック', '缶', '丁', '玉', '株', '合', '杯', 'cm'];
const UNITS_ALONE = ['少々', '適量', 'ひとつまみ', 'お好みで']; // 数字がいらない

function joinAmount(number, unit) {
  if (UNITS_ALONE.includes(unit)) return unit;
  const n = number.normalize('NFKC').trim();
  if (!n) return '';
  return UNITS_BEFORE.includes(unit) ? unit + n : n + unit;
}

// joinAmount の逆。一覧にない書き方は、単位なしの文字としてそのまま残す
function splitAmount(amount) {
  if (UNITS_ALONE.includes(amount)) return { number: '', unit: amount };
  const isNumber = (s) => /^\d[\d./~と]*$/.test(s);
  for (const unit of UNITS_BEFORE)
    if (amount.startsWith(unit) && isNumber(amount.slice(unit.length))) return { number: amount.slice(unit.length), unit };
  for (const unit of UNITS_AFTER)
    if (amount.endsWith(unit) && isNumber(amount.slice(0, -unit.length))) return { number: amount.slice(0, -unit.length), unit };
  return { number: amount, unit: '' };
}

function ingredientEditor(initial) {
  const rows = h('div', { class: 'ingredient-rows' });

  function addRow({ name = '', amount = '' } = {}, before = null) {
    const parts = splitAmount(amount);
    const nameInput = h('input', {
      type: 'text',
      class: 'ing-name',
      'aria-label': '材料名',
      placeholder: '材料名',
      value: name,
      onpaste: (e) => {
        // 複数行の貼り付けは、1行ずつ別の材料にする
        const items = parseIngredients(e.clipboardData.getData('text'));
        if (items.length < 2) return;
        e.preventDefault();
        formDirty = true;
        for (const item of items) addRow(item, row);
        if (!nameInput.value.trim() && !numberInput.value.trim()) row.remove();
      },
    });
    const numberInput = h('input', {
      type: 'text',
      inputMode: 'decimal',
      autocomplete: 'off',
      class: 'ing-number',
      'aria-label': '数量',
      placeholder: '数量',
      value: parts.number,
    });
    const option = (u) => h('option', { value: u }, u);
    const unitSelect = h(
      'select',
      { class: 'ing-unit', 'aria-label': '単位', onchange: () => toggleNumber() },
      h('option', { value: '' }, '単位'),
      [...UNITS_BEFORE, ...UNITS_AFTER, ...UNITS_ALONE].map(option),
    );
    unitSelect.value = parts.unit;
    const toggleNumber = () => (numberInput.disabled = UNITS_ALONE.includes(unitSelect.value));
    toggleNumber();

    // Enter で保存されてしまわないよう、次の欄へ進める(変換の確定は除く)
    const enterTo = (next) => (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      next().focus();
    };
    nameInput.addEventListener('keydown', enterTo(() => (numberInput.disabled ? unitSelect : numberInput)));
    numberInput.addEventListener('keydown', enterTo(() => unitSelect));

    const row = h(
      'div',
      { class: 'ingredient-row' },
      nameInput,
      numberInput,
      unitSelect,
      h(
        'button',
        {
          type: 'button',
          class: 'remove',
          'aria-label': 'この材料を消す',
          onclick: () => {
            formDirty = true;
            row.remove();
            if (!rows.children.length) addRow();
          },
        },
        '×',
      ),
    );
    row.read = () => ({ name: nameInput.value.trim(), amount: joinAmount(numberInput.value, unitSelect.value) });
    rows.insertBefore(row, before);
    return nameInput;
  }

  initial.forEach((i) => addRow(i));
  while (rows.children.length < 3) addRow();

  const el = h(
    'div',
    { class: 'field', role: 'group', 'aria-labelledby': 'l-ingredients' },
    h('span', { class: 'label', id: 'l-ingredients' }, '材料'),
    rows,
    h('button', { type: 'button', class: 'button', onclick: () => addRow().focus() }, '材料を追加'),
  );
  return { el, read: () => [...rows.children].map((row) => row.read()).filter((i) => i.name || i.amount) };
}

const PHRASES = [
  ['切る', '混ぜる', '加える', '炒める', '焼く', '煮る', 'ゆでる', '揚げる', '蒸す', '冷ます', '盛り付ける'],
  ['弱火で', '中火で', '強火で', 'レンジで', 'ふたをして', '1分', '3分', '5分', '10分'],
];

// 手順を1つずつの欄で入力する。改行すると次の手順に分かれる
function stepEditor(initial, getIngredientNames) {
  const rows = h('div', { class: 'step-rows' });
  let active; // ボタンの言葉を差し込む先
  let composing = false;

  const activate = (area) => {
    active = area;
    for (const row of rows.children) row.classList.toggle('active', row.contains(area));
  };
  const fit = (area) => {
    if (CSS.supports('field-sizing', 'content')) return;
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight + 2}px`;
  };

  function removeRow(row) {
    const neighbor = row.previousElementSibling || row.nextElementSibling;
    row.remove();
    formDirty = true;
    const area = neighbor ? neighbor.querySelector('textarea') : addRow();
    activate(area);
    return area;
  }

  function splitLines(area) {
    if (composing || !area.value.includes('\n')) return;
    const parts = area.value.split('\n').filter((p, i, all) => p.trim() || i === all.length - 1);
    area.value = parts[0];
    fit(area);
    let last = area;
    for (const part of parts.slice(1)) last = addRow(part, last.closest('.step-row').nextSibling);
    last.focus();
    // 文の途中で改行したときは、分かれた後半の先頭から続ける
    last.setSelectionRange(0, 0);
  }

  function addRow(text = '', before = null) {
    const area = h('textarea', {
      rows: 1,
      'aria-label': '手順',
      value: text,
      onfocus: () => activate(area),
      oncompositionstart: () => (composing = true),
      oncompositionend: () => {
        composing = false;
        splitLines(area);
      },
      oninput: () => {
        fit(area);
        splitLines(area);
      },
      onkeydown: (e) => {
        if (e.key !== 'Backspace' || area.value || e.isComposing || rows.children.length < 2) return;
        e.preventDefault();
        removeRow(row).focus();
      },
    });
    const row = h(
      'div',
      { class: 'step-row' },
      area,
      h('button', { type: 'button', class: 'remove', 'aria-label': 'この手順を消す', onclick: () => removeRow(row) }, '×'),
    );
    rows.insertBefore(row, before);
    requestAnimationFrame(() => fit(area));
    return area;
  }

  function insert(word) {
    if (composing) {
      // 変換中の文字を確定させてから差し込む
      active.blur();
      active.focus();
    }
    active.setRangeText(word, active.selectionStart, active.selectionEnd, 'end');
    formDirty = true;
    fit(active);
  }
  const chip = (word) =>
    h(
      'button',
      {
        type: 'button',
        class: 'chip',
        onpointerdown: (e) => e.pointerType === 'mouse' && e.preventDefault(),
        onmousedown: (e) => e.preventDefault(), // 入力欄のカーソルを保つ
        onclick: () => insert(word),
      },
      word,
    );

  const names = h('div', { class: 'phrase-row' });
  const refresh = () => {
    const words = [...new Set(getIngredientNames()), 'を', 'と', 'に', 'で', '、'];
    if (words.join('\n') === refresh.last) return;
    refresh.last = words.join('\n');
    names.replaceChildren(...words.map(chip));
  };
  refresh();

  initial.forEach((s) => addRow(s));
  if (!rows.children.length) addRow();
  activate(rows.lastElementChild.querySelector('textarea'));

  const el = h(
    'div',
    { class: 'field', role: 'group', 'aria-labelledby': 'l-steps' },
    h('span', { class: 'label', id: 'l-steps' }, '作り方'),
    h('p', { class: 'hint' }, '改行すると次の手順に進みます。下のボタンで言葉を差し込めます。'),
    rows,
    h('div', { class: 'phrases' }, names, PHRASES.map((words) => h('div', { class: 'phrase-row' }, words.map(chip)))),
    h(
      'button',
      {
        type: 'button',
        class: 'button',
        onclick: () => {
          const area = addRow();
          activate(area);
          // スマホではキーボードを出さず、ボタンだけでも書けるようにする
          if (matchMedia('(pointer: fine)').matches) area.focus();
        },
      },
      '手順を追加',
    ),
  );
  return {
    el,
    refresh,
    read: () => [...rows.querySelectorAll('textarea')].map((a) => a.value.trim()).filter(Boolean),
  };
}

// 数字だけなら単位をつけて保存する。「1時間」など以前の自由入力はそのまま残す
const withUnit = (text, unit) => {
  const value = text.normalize('NFKC').trim();
  return /^\d+$/.test(value) ? value + unit : text.trim();
};

// スマホではテンキーが開く数字の欄。単位は欄の横に出す
function numberField(label, name, unit, value, placeholder) {
  const number = value.endsWith(unit) ? value.slice(0, -unit.length) : '';
  const suffix = h('span', { class: 'unit' }, unit);
  const showUnit = () => (suffix.hidden = !/^\d*$/.test(input.value.normalize('NFKC').trim()));
  const input = h('input', {
    type: 'text',
    inputMode: 'numeric',
    autocomplete: 'off',
    name,
    id: `f-${name}`,
    placeholder,
    value: /^\d+$/.test(number) ? number : value,
    oninput: showUnit,
  });
  showUnit();
  return h('div', { class: 'field' }, h('label', { htmlFor: input.id }, label), h('div', { class: 'with-unit' }, input, suffix));
}

function editView(id) {
  const r = id ? recipes.find((x) => x.id === id) : null;
  if (id && !r) return notFound();

  const ingredients = ingredientEditor(r?.ingredients ?? []);
  const steps = stepEditor(r?.steps ?? [], () => ingredients.read().map((i) => i.name).filter(Boolean));
  for (const type of ['input', 'click', 'focusout']) ingredients.el.addEventListener(type, steps.refresh);
  let photo = r?.photo || '';
  const preview = h('div', { class: 'hero' });
  const removePhoto = h(
    'button',
    {
      type: 'button',
      class: 'button',
      onclick: () => {
        photo = '';
        formDirty = true;
        showPhoto();
      },
    },
    '写真を外す',
  );
  function showPhoto() {
    preview.replaceChildren(...(photo ? [photoEl(photo, '写真のプレビュー')] : []));
    preview.hidden = removePhoto.hidden = !photo;
  }
  showPhoto();

  const field = (label, name, props = {}, hint) => {
    const { rows, ...rest } = props;
    const input = h(rows ? 'textarea' : 'input', { name, id: `f-${name}`, ...(rows ? { rows } : { type: 'text' }), ...rest });
    return h('div', { class: 'field' }, h('label', { htmlFor: `f-${name}` }, label), hint && h('p', { class: 'hint' }, hint), input);
  };

  let saving = false;
  return h(
    'form',
    {
      class: 'edit',
      oninput: () => (formDirty = true),
      onsubmit: guard(async (e) => {
        e.preventDefault();
        if (saving) return;
        saving = true;
        try {
          const f = Object.fromEntries(new FormData(e.target));
          const current = recipes.find((x) => x.id === id);
          const saved = await store.saveRecipe({
            ...r,
            ...current, // 編集中に同期で届いたお気に入りや記録を残す
            title: f.title.trim(),
            servings: withUnit(f.servings, '人分'),
            time: withUnit(f.time, '分'),
            tags: [...new Set(f.tags.split(/[\s、,]+/).filter(Boolean))],
            ingredients: ingredients.read(),
            steps: steps.read(),
            memo: f.memo.trim(),
            source: f.source.trim(),
            photo,
          });
          formDirty = false;
          navigator.storage?.persist?.();
          location.replace(`#/r/${saved.id}`);
        } finally {
          saving = false;
        }
      }),
    },
    h('h1', {}, r ? 'レシピを編集' : 'レシピを書く'),
    field('料理名', 'title', { required: true, value: r?.title ?? '' }),
    h(
      'div',
      { class: 'pair' },
      numberField('分量', 'servings', '人分', r?.servings ?? '', '2'),
      numberField('時間', 'time', '分', r?.time ?? '', '20'),
    ),
    ingredients.el,
    steps.el,
    field('タグ', 'tags', { placeholder: '和食 作り置き', value: r?.tags.join(' ') ?? '' }, '空白で区切ります。'),
    field('メモ', 'memo', { rows: 3, value: r?.memo ?? '' }),
    field('参考にしたもの', 'source', { placeholder: 'URL や本の名前', value: r?.source ?? '' }),
    h(
      'div',
      { class: 'field' },
      h('label', { htmlFor: 'f-photo' }, '写真'),
      preview,
      h('input', {
        type: 'file',
        id: 'f-photo',
        accept: 'image/*',
        onchange: guard(async (e) => {
          const [file] = e.target.files;
          if (!file) return;
          try {
            photo = await store.addPhoto(file);
            showPhoto();
          } catch {
            throw new Error('この写真は読み込めませんでした。JPEG か PNG を選んでください');
          } finally {
            e.target.value = '';
          }
        }),
      }),
      removePhoto,
    ),
    h('div', { class: 'actions sticky' }, h('button', { class: 'button primary' }, '保存する'), h('a', { class: 'button', href: r ? `#/r/${id}` : '#/' }, 'やめる')),
  );
}

// ---------- 設定 ----------

function settingsView() {
  const config = store.getConfig();

  const syncSection = config
    ? h(
        'section',
        {},
        h('h2', {}, '同期'),
        h('p', {}, h('strong', {}, config.repo), ' と同期しています。'),
        store.syncStatus.state === 'error' && h('p', { class: 'error' }, store.syncStatus.message),
        h(
          'div',
          { class: 'actions' },
          h('button', { type: 'button', class: 'button primary', onclick: () => store.sync() }, '今すぐ同期'),
          h(
            'button',
            {
              type: 'button',
              class: 'button',
              onclick: () => {
                if (!confirm('同期をやめて、この端末からトークンを消しますか? レシピは残ります。')) return;
                store.disconnect();
                render();
              },
            },
            '同期をやめる',
          ),
        ),
      )
    : h(
        'form',
        {
          onsubmit: guard(async (e) => {
            e.preventDefault();
            const f = Object.fromEntries(new FormData(e.target));
            await store.connect(f.repo.trim(), f.token.trim());
            await store.sync();
            await render();
            if (store.syncStatus.state === 'ok') toast('同期しました');
          }),
        },
        h('h2', {}, '同期'),
        h('p', {}, '今はこの端末の中だけに保存しています。GitHub の非公開リポジトリにつなぐと、スマホとPCで同じレシピを使えます。'),
        h(
          'ol',
          { class: 'guide' },
          h('li', {}, h('a', { href: 'https://github.com/new?name=recipes-data&visibility=private', target: '_blank', rel: 'noopener' }, 'レシピ保存用のリポジトリ'), 'を Private で作る'),
          h(
            'li',
            {},
            h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'トークン'),
            'を作る。Only select repositories でそのリポジトリだけを選び、Contents を Read and write にする',
          ),
          h('li', {}, '下に入力してつなぐ'),
        ),
        h('div', { class: 'field' }, h('label', { htmlFor: 'f-repo' }, 'リポジトリ'), h('input', { id: 'f-repo', name: 'repo', type: 'text', required: true, placeholder: 'ユーザー名/recipes-data', autocapitalize: 'off', spellcheck: false })),
        h('div', { class: 'field' }, h('label', { htmlFor: 'f-token' }, 'トークン'), h('p', { class: 'hint' }, 'この端末のブラウザにだけ保存され、GitHub 以外には送られません。'), h('input', { id: 'f-token', name: 'token', type: 'password', required: true, autocomplete: 'off', placeholder: 'github_pat_…' })),
        h('button', { class: 'button primary' }, 'つなぐ'),
      );

  const fileInput = h('input', {
    type: 'file',
    accept: '.json,application/json',
    hidden: true,
    onchange: guard(async (e) => {
      const [file] = e.target.files;
      if (!file) return;
      e.target.value = '';
      const count = await store.importBackup(file);
      await reload();
      toast(count ? `${count}件を読み込みました` : '新しく読み込むレシピはありませんでした');
    }),
  });

  return h(
    'section',
    { class: 'settings' },
    h('a', { class: 'back', href: '#/' }, '← 一覧'),
    h('h1', {}, '設定'),
    syncSection,
    h(
      'section',
      {},
      h('h2', {}, 'バックアップ'),
      h('p', {}, 'レシピと写真を1つのファイルに書き出します。'),
      h(
        'div',
        { class: 'actions' },
        h(
          'button',
          {
            type: 'button',
            class: 'button',
            onclick: guard(async () => {
              const { blob, missing } = await store.exportBackup();
              const url = URL.createObjectURL(blob);
              h('a', { href: url, download: `recipes-${today()}.json` }).click();
              setTimeout(() => URL.revokeObjectURL(url), 60000);
              if (missing) toast(`写真${missing}枚は取得できず、含まれていません`);
            }),
          },
          '書き出す',
        ),
        h('button', { type: 'button', class: 'button', onclick: () => fileInput.click() }, '読み込む'),
        fileInput,
      ),
    ),
  );
}

const notFound = () =>
  h('section', { class: 'welcome' }, h('h1', {}, 'レシピが見つかりません'), h('p', {}, '削除されたか、まだ同期されていない可能性があります。'), h('a', { class: 'button', href: '#/' }, '一覧へ戻る'));

// ---------- 画面の切り替え ----------

const route = () => location.hash.replace(/^#\/?/, '').split('/');
let currentHash = location.hash;

async function render() {
  releaseWakeLock();
  await reload();
  const [page, id] = route();
  const view =
    page === 'r' ? detailView(id)
    : page === 'new' ? editView()
    : page === 'edit' ? editView(id)
    : page === 'settings' ? settingsView()
    : listView();
  main.replaceChildren(view);
  document.title = (page === 'r' && recipes.find((r) => r.id === id)?.title) || 'レシピ帳';
}

window.addEventListener('hashchange', guard(async () => {
  if (location.hash === currentHash) return;
  if (formDirty && !confirm('保存していない内容があります。破棄しますか?')) {
    history.pushState(null, '', currentHash || '#/');
    return;
  }
  formDirty = false;
  currentHash = location.hash;
  await render();
  window.scrollTo(0, 0);
}));

window.addEventListener('beforeunload', (e) => formDirty && e.preventDefault());

const syncLabels = { off: '', busy: '同期中…', ok: '同期済み', offline: 'オフライン', error: '同期エラー' };
store.onSync(({ state, message }, changed) => {
  syncButton.textContent = syncLabels[state];
  syncButton.dataset.state = state;
  syncButton.title = message;
  syncButton.hidden = state === 'off';
  if (state === 'error') toast(`同期できませんでした: ${message}`);
  if (!changed) return;
  // 入力中や調理中(材料のチェック)の画面は作り直さず、データだけ更新する
  const [page] = route();
  guard(page === '' ? render : reload)();
});
syncButton.addEventListener('click', () => {
  if (store.syncStatus.state === 'error') location.hash = '#/settings';
  else store.sync();
});

document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && store.sync());
window.addEventListener('online', () => store.sync());

guard(async () => {
  await render();
  store.sync();
})();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.error);
