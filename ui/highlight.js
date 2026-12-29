// A small line tokenizer for diffs. It colours comments, strings, numbers, keywords and type
// names, which is enough to read a patch; it is not a parser. Each call handles one line and
// carries block-comment and triple-quote state in `st` between lines of the same side.
window.DifficodeHighlight = (function () {
  'use strict';

  const words = (list) => new Set(list.split(' '));
  const C_LIKE = { line: ['//'], block: ['/*', '*/'], str: '"\'`', types: true };
  const HASH = { line: ['#'], str: '"\'', types: true };

  const LANGS = {
    kotlin: {
      ...C_LIKE,
      str: '"\'',
      triple: true,
      kw: words(
        'package import class interface object fun val var if else when for while do return break continue ' +
          'is in as null true false this super throw try catch finally typealias constructor init companion ' +
          'data sealed enum annotation open abstract override private protected public internal lateinit ' +
          'const suspend inline noinline crossinline reified operator infix tailrec vararg by get set where out value',
      ),
    },
    java: {
      ...C_LIKE,
      str: '"\'',
      kw: words(
        'package import class interface enum record extends implements new if else switch case default for ' +
          'while do return break continue instanceof null true false this super throw throws try catch finally ' +
          'public private protected static final abstract synchronized volatile transient native void int long ' +
          'short byte char boolean float double var yield sealed permits',
      ),
    },
    js: {
      ...C_LIKE,
      kw: words(
        'import export from default class extends function return if else switch case for while do break ' +
          'continue new delete typeof instanceof in of null undefined true false this super throw try catch ' +
          'finally const let var async await yield static get set void',
      ),
    },
    go: {
      ...C_LIKE,
      kw: words(
        'package import func return if else switch case default for range break continue go defer select chan ' +
          'map struct interface type var const nil true false fallthrough goto',
      ),
    },
    rust: {
      ...C_LIKE,
      str: '"',
      kw: words(
        'use mod pub crate self super fn let mut const static struct enum trait impl for in while loop if else ' +
          'match return break continue as ref move async await dyn where type unsafe true false Self',
      ),
    },
    swift: {
      ...C_LIKE,
      str: '"',
      triple: true,
      kw: words(
        'import class struct enum protocol extension func let var if else guard switch case default for in ' +
          'while repeat return break continue nil true false self super throw throws try catch do defer init ' +
          'deinit static private fileprivate internal public open final override mutating lazy weak unowned ' +
          'async await actor some any where as is',
      ),
    },
    c: {
      ...C_LIKE,
      str: '"\'',
      kw: words(
        'if else switch case default for while do return break continue goto sizeof typedef struct union enum ' +
          'static extern const volatile inline void int long short char unsigned signed float double bool ' +
          'class namespace template typename public private protected virtual override new delete this nullptr ' +
          'true false using auto try catch throw constexpr noexcept',
      ),
    },
    cs: {
      ...C_LIKE,
      str: '"\'',
      kw: words(
        'using namespace class struct interface enum record new if else switch case default for foreach in ' +
          'while do return break continue is as null true false this base throw try catch finally public ' +
          'private protected internal static readonly const virtual override abstract sealed async await var ' +
          'void int long string bool double float decimal object get set init out ref',
      ),
    },
    py: {
      ...HASH,
      triple: true,
      kw: words(
        'import from as def class return if elif else for while in not and or is None True False try except ' +
          'finally raise with yield lambda pass break continue global nonlocal assert async await del match case self',
      ),
    },
    rb: {
      ...HASH,
      kw: words(
        'require def class module end return if elsif else unless case when for while until do in not and or ' +
          'nil true false self begin rescue ensure raise yield then next break attr_reader attr_accessor private',
      ),
    },
    sh: {
      ...HASH,
      types: false,
      kw: words(
        'if then elif else fi for while until do done case esac in function return exit local export readonly ' +
          'set unset shift source echo cd test',
      ),
    },
    php: {
      ...C_LIKE,
      line: ['//', '#'],
      str: '"\'',
      kw: words(
        'namespace use class interface trait extends implements function fn return if else elseif switch case ' +
          'default for foreach while do break continue new null true false public private protected static ' +
          'final abstract const echo throw try catch finally match readonly',
      ),
    },
    sql: {
      line: ['--'],
      block: ['/*', '*/'],
      str: "'\"",
      fold: true,
      kw: words(
        'select from where and or not null is in as join left right inner outer on group by order having limit ' +
          'offset insert into values update set delete create table index view alter add drop column primary ' +
          'key foreign references default unique constraint if exists begin commit rollback case when then else ' +
          'end union all distinct with returning',
      ),
    },
    data: { line: ['#'], str: '"\'', kw: words('true false null yes no on off'), keys: true },
    json: { str: '"', kw: words('true false null'), keys: true },
    css: { block: ['/*', '*/'], str: '"\'', kw: new Set() },
    html: { block: ['<!--', '-->'], str: '"\'', kw: new Set() },
  };
  LANGS.ts = {
    ...LANGS.js,
    kw: new Set([
      ...LANGS.js.kw,
      ...words(
        'type interface enum implements namespace declare readonly abstract public private protected as is ' +
          'keyof infer satisfies never unknown any string number boolean object',
      ),
    ]),
  };
  LANGS.dart = LANGS.java;
  LANGS.groovy = LANGS.java;

  const EXT = {
    kt: 'kotlin', kts: 'kotlin', java: 'java', js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'ts', tsx: 'ts',
    go: 'go', rs: 'rust', swift: 'swift', c: 'c', h: 'c', cc: 'c', cpp: 'c', hpp: 'c', m: 'c', mm: 'c', cs: 'cs',
    py: 'py', rb: 'rb', sh: 'sh', bash: 'sh', zsh: 'sh', php: 'php', sql: 'sql', yml: 'data', yaml: 'data',
    toml: 'data', properties: 'data', json: 'json', css: 'css', scss: 'css', html: 'html', xml: 'html', svg: 'html',
    vue: 'html', dart: 'dart', gradle: 'groovy', groovy: 'groovy',
  };

  const IDENT = /[A-Za-z_$][\w$]*/y;
  const NUMBER = /\d[\w.]*/y;
  const KEY = /^(\s*(?:-\s+)?)([\w.\-/"' ]+?)(\s*[:=])(?=\s|$)/;

  function languageOf(path) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (name === 'Dockerfile' || name === 'Makefile') return 'sh';
    const dot = name.lastIndexOf('.');
    return dot < 0 ? null : EXT[name.slice(dot + 1).toLowerCase()] || null;
  }

  /**
   * @param {string} s one line of code
   * @param {string|null} lang a key from `languageOf`
   * @param {{ block?: boolean, triple?: string, fresh?: boolean }} st state carried between lines
   * @returns {Array<[string, string]>} [text, class] pairs covering the whole line
   */
  function tokenize(s, lang, st) {
    const L = LANGS[lang];
    if (!L || s.length > 2000) return [[s, '']];
    const out = [];
    const push = (text, cls) => {
      if (!text) return;
      const last = out[out.length - 1];
      if (last && last[1] === cls) last[0] += text;
      else out.push([text, cls]);
    };
    const n = s.length;
    let i = 0;

    if (st.block) {
      const end = s.indexOf(L.block[1]);
      if (end < 0) return [[s, 'c']];
      i = end + L.block[1].length;
      push(s.slice(0, i), 'c');
      st.block = false;
    } else if (st.triple) {
      const end = s.indexOf(st.triple);
      if (end < 0) return [[s, 's']];
      i = end + 3;
      push(s.slice(0, i), 's');
      st.triple = '';
    } else if (st.fresh && L.block && L.block[0] === '/*' && /^\s*\*(\s|\/|$)/.test(s)) {
      // A hunk that starts inside a doc comment: its lines begin with "*".
      return [[s, 'c']];
    }
    st.fresh = false;

    if (L.keys && i === 0) {
      const m = KEY.exec(s);
      if (m) {
        push(m[1], '');
        push(m[2], 't');
        i = m[1].length + m[2].length;
      }
    }

    while (i < n) {
      const ch = s[i];
      if (L.block && s.startsWith(L.block[0], i)) {
        const end = s.indexOf(L.block[1], i + L.block[0].length);
        if (end < 0) {
          push(s.slice(i), 'c');
          st.block = true;
          return out;
        }
        push(s.slice(i, end + L.block[1].length), 'c');
        i = end + L.block[1].length;
        continue;
      }
      if (L.line && L.line.some((mark) => s.startsWith(mark, i))) {
        push(s.slice(i), 'c');
        return out;
      }
      if (L.str.includes(ch)) {
        if (L.triple && s.startsWith(ch.repeat(3), i)) {
          const end = s.indexOf(ch.repeat(3), i + 3);
          if (end < 0) {
            push(s.slice(i), 's');
            st.triple = ch.repeat(3);
            return out;
          }
          push(s.slice(i, end + 3), 's');
          i = end + 3;
          continue;
        }
        let j = i + 1;
        while (j < n && s[j] !== ch) j += s[j] === '\\' ? 2 : 1;
        j = Math.min(j + 1, n);
        const isKey = L.keys && lang === 'json' && /^\s*:/.test(s.slice(j));
        push(s.slice(i, j), isKey ? 't' : 's');
        i = j;
        continue;
      }
      if (ch >= '0' && ch <= '9') {
        NUMBER.lastIndex = i;
        const m = NUMBER.exec(s);
        push(m[0], 'n');
        i += m[0].length;
        continue;
      }
      IDENT.lastIndex = i;
      const id = IDENT.exec(s);
      if (id) {
        const word = id[0];
        const isKeyword = L.kw.has(L.fold ? word.toLowerCase() : word);
        push(word, isKeyword ? 'k' : L.types && /^[A-Z][A-Za-z0-9]*[a-z]/.test(word) ? 't' : '');
        i += word.length;
        continue;
      }
      if (ch === '@' && L.types) {
        IDENT.lastIndex = i + 1;
        const anno = IDENT.exec(s);
        if (anno) {
          push('@' + anno[0], 't');
          i += anno[0].length + 1;
          continue;
        }
      }
      push(ch, '');
      i++;
    }
    return out;
  }

  return { languageOf, tokenize };
})();
