// A document for the dashboard's elements under node:test: the element tree with classes, attributes and data, and events that bubble from the
// element dispatched on. A selector is one class. Markup set through innerHTML is not parsed: a class it names is answered by one empty
// element of that class, attached where the markup was set.

class Element {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.className = '';
    this.markup = '';
    this.text = '';
  }

  get classList() {
    const names = () => this.className.split(' ').filter(Boolean);
    const contains = name => names().includes(name);
    const toggle = (name, force = !contains(name)) => {
      this.className = [...names().filter(other => other !== name), ...(force ? [name] : [])].join(' ');
    };
    return { contains, toggle, add: name => toggle(name, true), remove: name => toggle(name, false) };
  }

  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) {
    this.drop();
    this.text = String(value);
  }

  get innerHTML() { return this.markup; }
  set innerHTML(value) {
    this.drop();
    this.text = '';
    this.markup = String(value);
  }

  drop() {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
  }

  get firstChild() { return this.children[0] ?? null; }
  get nextElementSibling() {
    const siblings = this.parentNode?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }

  setAttribute(name, value) {
    if (name === 'class') this.className = String(value);
    else this.attributes.set(name, String(value));
  }
  getAttribute(name) { return name === 'class' ? this.className : this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }

  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, before) {
    if (child.tagName === '#fragment') {
      for (const node of [...child.children]) this.insertBefore(node, before);
      return child;
    }
    child.remove();
    const at = before === null ? this.children.length : this.children.indexOf(before);
    this.children.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }
  remove() {
    const siblings = this.parentNode?.children;
    siblings?.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }
  contains(node) { return node !== null && (node === this || this.children.some(child => child.contains?.(node))); }

  matches(selector) { return typeof this.className === 'string' && this.classList.contains(selector.slice(1)); }
  closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) ?? null; }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) {
    const found = this.querySelectorAll(selector)[0];
    if (found) return found;
    if (new RegExp(`class="(?:[^"]* )?${selector.slice(1)}[ "]`).test(this.markup)) {
      const stub = new Element('div');
      stub.className = selector.slice(1);
      return this.appendChild(stub);
    }
    return this.children.reduce((hit, child) => hit ?? child.querySelector(selector), null);
  }

  addEventListener(type, listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
  removeEventListener(type, listener) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(other => other !== listener)); }
  /** Runs the listeners of `type` on this element and on each ancestor, and answers what they returned. */
  dispatch(type) {
    const event = { type, target: this, preventDefault() {}, stopPropagation() {} };
    const answers = [];
    for (let node = this; node !== null; node = node.parentNode) {
      for (const listener of node.listeners.get(type) ?? []) answers.push(listener(event));
    }
    return answers;
  }
  /** A user's click, which a disabled control takes none of; it resolves once the click's listeners have. */
  click() { return this.disabled ? Promise.resolve() : Promise.all(this.dispatch('click')); }

  focus() {}
  getBoundingClientRect() { return { left: 0, right: 0, top: 0, height: 0 }; }
}

class TextNode extends Element {
  constructor(text) {
    super('#text');
    this.text = String(text);
  }
}

/** Installs the document over `globalThis.document` for the length of the test `t`, and answers it. */
export function installDocument(t) {
  const listeners = new Element('#document');
  const document = {
    activeElement: null,
    createElement: tag => new Element(tag),
    createElementNS: (_namespace, tag) => Object.defineProperty(new Element(tag), 'className', { value: { baseVal: '' } }),
    createTextNode: text => new TextNode(text),
    createDocumentFragment: () => new Element('#fragment'),
    addEventListener: (type, listener) => listeners.addEventListener(type, listener),
    removeEventListener: (type, listener) => listeners.removeEventListener(type, listener),
    querySelector: () => null,
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = document;
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  return document;
}
