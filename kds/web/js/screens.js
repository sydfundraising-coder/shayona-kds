/* Kitchen screens: station (prep), window (expo), front counter, customer board */
(function () {
  const K = window.KDS, st = K.state, api = K.api, esc = K.esc;

  const LAYOUTS = {
    station: [['tickets', 'Tickets'], ['rail', 'Docket rail'], ['list', 'List'], ['summary', 'Item summary']],
    window: [['makeline', 'Make line'], ['summary', 'Item summary'], ['tickets', 'Tickets'], ['rail', 'Docket rail'], ['list', 'List']],
    front: [['columns', 'Status columns'], ['tickets', 'Tickets'], ['list', 'List']],
  };
  const DEFAULTS = { layout: null, size: 'm', fs: 1, sort: 'oldest', theme: 'dark', sound: true, vol: 'high', alert: null, sidebar: false, others: true, coming: true };

  // ------------------------------------------------------------------ dismissed cancelled orders
  const dismissed = () => { try { return new Set(JSON.parse(localStorage.getItem('kds.dismissed') || '[]')); } catch (_) { return new Set(); } };
  const dismiss = (id) => { const s = dismissed(); s.add(id); try { localStorage.setItem('kds.dismissed', JSON.stringify([...s].slice(-300))); } catch (_) {} };
  const showCancelled = (o) => o.status === 'cancelled' && !dismissed().has(o.id) && Date.now() - new Date(o.cancelled_at || o.updated_at) < 30 * 60e3;

  // ------------------------------------------------------------------ hold-until-complete + part pickup
  let catMapFor = null, catMap = new Map();
  function catRow(it) {
    if (catMapFor !== st.cfg) { catMap = new Map(st.cfg.catalog.map((c) => [c.variation_id, c])); catMapFor = st.cfg; }
    return catMap.get(it.variation_id);
  }
  // items marked "hold" are not handed out until everything else in the order is ready
  K.isHeld = function (it) {
    const c = catRow(it);
    if (c && c.hold != null) return !!c.hold;
    const cat = st.cfg.categories.find((k) => (c && k.square_id === c.category_id) || k.name === it.category_name);
    return !!cat?.hold;
  };
  // items handed over at an event station never come to the front counter, so they don't count there
  const liveItems = (o) => (st.itemsByOrder.get(o.id) || []).filter((i) => !i.removed && !i.hand_over);
  const allWindowDone = (o) => liveItems(o).every((i) => i.qty_window >= i.qty);
  K.pickup = function (o) {
    const items = liveItems(o), allReady = items.length > 0 && items.every((i) => i.qty_window >= i.qty);
    let total = 0, readyOrDone = 0, collectable = 0;
    items.forEach((it) => {
      const held = !allReady && K.isHeld(it), waiting = it.qty_window - it.qty_front;
      total += it.qty; collectable += held ? 0 : waiting; readyOrDone += it.qty_front + (held ? 0 : waiting);
    });
    return { allReady, total, readyOrDone, collectable, items };
  };

  // ------------------------------------------------------------------ uncollected orders
  const ucMin = () => Math.max(0, +K.setting('uncollected_minutes', 5) || 0);
  // when an order (or the part of it that can be collected) became ready
  function readySince(o) {
    const pk = K.pickup(o);
    if (o.status !== 'ready' && !pk.collectable) return null;
    if (o.status === 'ready' && o.ready_at) return o.ready_at;
    const ts = pk.items.filter((i) => i.qty_window > i.qty_front && (pk.allReady || !K.isHeld(i))).map((i) => i.window_at || i.prepared_at).filter(Boolean).sort();
    return ts[0] || o.updated_at;
  }
  // ms the order has been waiting for collection beyond the limit (0 = not overdue)
  function uncollected(o) {
    const m = ucMin(); if (!m || ['cancelled', 'completed'].includes(o.status)) return 0;
    const since = readySince(o); if (!since) return 0;
    const age = Date.now() - new Date(since);
    return age >= m * 60e3 ? age : 0;
  }
  K.readySince = readySince; K.uncollected = uncollected;

  // ------------------------------------------------------------------ small renderers
  // online orders are called by the customer's NAME (that's what Square Online shows them); walk-ins by number
  const byName = (o) => !!(o && o.is_online && String(o.customer_name || '').trim());
  const ono = (o) => { if (byName(o)) return String(o.customer_name).trim(); const n = String(o.order_no ?? o.kds_seq ?? ''); return /^\d+$/.test(n) ? '#' + n : n; };
  const onoHtml = (o) => `<span class="ono${byName(o) ? ' oname' : ''}">${esc(ono(o))}</span>`;
  const whoHtml = (o) => (o.customer_name && !byName(o) ? `<span class="who">${esc(o.customer_name)}</span>` : '');
  K.ono = ono; K.byName = byName;
  const modClass = (m) => /spicy|chilli|hot/i.test(m) ? 'hot' : /jain/i.test(m) ? 'jain' : '';
  const PACK_WORDS = /^(take ?away|takeaway|box|to go|plate|dine in|eat in|for here)$/i;
  function modsHtml(it) {
    const mods = (it.modifiers || []).filter((m) => !PACK_WORDS.test(String(m).trim()));
    return mods.length ? `<div class="mods">${mods.map((m) => `<span class="mod ${modClass(m)}">${esc(m)}</span>`).join('')}</div>` : '';
  }
  const PACK_LABEL = { BOX: 'TAKE AWAY', PLATE: 'DINE-IN' };
  const packLabel = (p) => PACK_LABEL[p === 'BOX' ? 'BOX' : 'PLATE'];
  K.packLabel = packLabel;
  // Box/Plate badge — hidden for categories where it doesn't matter (e.g. drinks), unless it's an explicit BOX
  const showPack = (it) => it.pack === 'BOX' || !(K.setting('pack_hidden_categories', []) || []).some((c) => String(c).toLowerCase() === String(it.category_name || '').toLowerCase());
  K.showPack = showPack;
  const dots = (done, total) => total > 1 && total <= 12 ? `<div class="dots">${Array.from({ length: total }, (_, i) => `<span class="dot ${i < done ? 'on' : ''}"></span>`).join('')}</div>` : '';
  const timerHtml = (since, th) => `<span class="timer ${K.ageClass(since, th)}" data-since="${esc(since)}" data-warn="${th.warn}" data-late="${th.late}">${K.mmss(Date.now() - new Date(since))}</span>`;

  function badges(o) {
    const b = [];
    if (o.status === 'cancelled') b.push(`<span class="pill badge-cancel">${o.refunded ? 'REFUNDED — DON\'T MAKE' : 'CANCELLED IN SQUARE'}</span>`);
    b.push(o.is_online ? `<span class="pill badge-online big">ONLINE${o.source_name && !/^online$/i.test(o.source_name) ? ' · ' + esc(o.source_name) : ''}</span>` : '<span class="pill badge-walk big">WALK-IN</span>');
    // order-level take away / dine-in summary
    const its = (st.itemsByOrder.get(o.id) || []).filter((i) => !i.removed && showPack(i));
    if (its.length) {
      const ta = its.some((i) => i.pack === 'BOX'), di = its.some((i) => i.pack !== 'BOX');
      b.push(ta && di ? '<span class="pill badge-ta big">TAKE AWAY + DINE-IN</span>' : ta ? '<span class="pill badge-ta big">TAKE AWAY</span>' : '<span class="pill badge-di big">DINE-IN</span>');
    }
    if (o.pickup_at) b.push(`<span class="pill badge-pickup">Pickup ${K.time(o.pickup_at)}</span>`);
    if (o.table_name) b.push(`<span class="pill badge-pickup">${esc(o.table_name)}</span>`);
    if (o.forced) b.push('<span class="pill badge-forced">Forced</span>');
    return `<div class="t-sub">${b.join('')}</div>`;
  }
  function head(o, th) {
    return `<div class="t-head">${onoHtml(o)}${whoHtml(o)}${timerHtml(o.received_at, th)}</div>`;
  }

  let curNew = new Map();     // items that just dropped in on the current screen (NEW tag)
  const newAtByKey = {};      // kept per screen, so changing layout keeps the NEW tags
  const isNew = (id) => curNew.has(id);

  // Big flashing banner across the top: which order just came in and what to make.
  // Stays until tapped (or a few seconds, per screen setting) — for kitchens too loud to hear the chime.
  function newOrderAlert(ctx, news) {
    const mode = ctx.p.alert || (ctx.kind === 'station' ? 'tap' : 'off');
    if (mode === 'off') return;
    const byOrder = new Map();
    news.forEach(({ id, n }) => {
      const it = st.items.find((x) => x.id === id); if (!it) return;
      const o = st.orders.find((x) => x.id === it.order_id); if (!o) return;
      if (!byOrder.has(o.id)) byOrder.set(o.id, { o, lines: [] });
      byOrder.get(o.id).lines.push(`${n}× ${it.item_name}`);
    });
    if (!byOrder.size) return;
    let box = document.getElementById('newalert');
    if (!box) {
      box = document.createElement('div'); box.id = 'newalert'; box.className = 'newalert';
      box.innerHTML = '<div class="na-title">🔔 NEW ORDER</div><div class="na-list"></div><div class="na-tap">Tap to dismiss</div>';
      box.onclick = () => { box.remove(); document.body.classList.remove('alerting'); };
      document.body.appendChild(box);
    }
    const list = box.querySelector('.na-list');
    byOrder.forEach(({ o, lines }) => {
      list.insertAdjacentHTML('afterbegin', `<div class="na-row ${o.is_online ? 'online' : ''}"><b>${esc(ono(o))}</b>${o.is_online ? '<span class="pill badge-online">ONLINE</span>' : ''}<span>${lines.map(esc).join(' · ')}</span></div>`);
    });
    while (list.children.length > 6) list.lastElementChild.remove();
    box.querySelector('.na-title').textContent = list.children.length > 1 ? `🔔 ${list.children.length} NEW ORDERS` : '🔔 NEW ORDER';
    document.body.classList.add('alerting');
    box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
    clearTimeout(box._t);
    if (mode !== 'tap') box._t = setTimeout(() => { box.remove(); document.body.classList.remove('alerting'); }, (+mode || 15) * 1000);
  }

  // per-screen item model
  function itemModel(it, kind, held) {
    const st0 = K.stationById(it.station_id);
    const unrouted = !it.station_id && !it.no_prep;
    if (kind === 'station') {
      const rem = it.qty - it.qty_prep;
      return { rem, total: it.qty, doneCount: it.qty_prep, cls: rem <= 0 ? 'done' : 'tap', tap: rem > 0 ? { stage: 'prep' } : null, status: '' };
    }
    if (kind === 'window') {
      const ready = it.qty_prep - it.qty_window, waiting = it.qty - it.qty_prep, rem = it.qty - it.qty_window;
      let cls, status = '', tap = null;
      if (rem <= 0) { cls = 'done'; status = 'Finished'; }
      else if (ready > 0) { cls = 'tap ready'; tap = { stage: 'window' }; status = `Ready to finish${waiting ? ` · ${waiting} more still at ${esc(st0?.name || 'station')}` : ''}`;
        return { rem: ready, total: ready, doneCount: 0, cls, tap, status }; }
      else if (unrouted) { cls = 'tap unrouted'; tap = { stage: 'window', force: true }; status = 'No station set — tap to finish anyway'; }
      else { cls = 'waiting'; status = `Waiting · ${esc(st0?.name || 'kitchen')}${it.qty > 1 ? ` (${it.qty_prep}/${it.qty} made)` : ''}`; }
      return { rem, total: it.qty, doneCount: it.qty_window, cls, tap, status };
    }
    // front
    const col = it.qty_window - it.qty_front, rem = it.qty - it.qty_front;
    let cls, status, tap = null;
    if (rem <= 0) { cls = 'done'; status = 'Collected'; }
    else if (col > 0 && held) { return { rem: col, total: col, doneCount: 0, cls: 'waiting', tap: null, status: 'Ready · held until the whole order is ready' }; }
    else if (col > 0) { return { rem: col, total: col, doneCount: 0, cls: 'tap ready', tap: { stage: 'front' }, status: `Ready to hand over${rem > col ? ` · ${rem - col} more to come` : ''}` }; }
    else if (it.qty_prep > it.qty_window) { cls = 'waiting'; status = 'At window'; }
    else { cls = 'waiting'; status = unrouted ? 'No station set' : `At ${esc(st0?.name || 'kitchen')} (${it.qty_prep}/${it.qty})`; }
    return { rem, total: it.qty, doneCount: it.qty_front, cls, tap, status };
  }
  // window + front only show what has actually been pushed to them
  function visibleItems(m, kind, p) {
    if (kind === 'station') return p && p.hideDone ? m.pending : m.items;
    if (m.o.status === 'cancelled') return m.items;
    if (kind === 'window') return m.items.filter((i) => i.qty_prep > i.qty_window);
    return m.items.filter((i) => i.qty_window > i.qty_front);
  }
  function itemRow(o, it, kind, cancelled) {
    const m = itemModel(it, kind, kind === 'front' && K.isHeld(it) && !allWindowDone(o));
    const tap = !cancelled && m.tap;
    const name = `${esc(it.item_name)}${it.variation_name ? ` <span class="ivar">· ${esc(it.variation_name)}</span>` : ''}`;
    const units = !tap ? 0 : kind === 'station' ? m.rem
      : kind === 'window' ? (m.tap.force ? m.rem : it.qty_prep - it.qty_window)
      : (m.tap.force ? m.rem : it.qty_window - it.qty_front);
    const multi = units > 1;
    const bumpAttrs = (n) => `data-act="bump" data-item="${it.id}" data-stage="${m.tap.stage}" data-n="${n}" ${m.tap.force ? 'data-force="1"' : ''}`;
    return `<li class="item ${tap ? m.cls : m.cls.replace('tap', '')} ${isNew(it.id) ? 'is-new' : ''}" ${tap ? bumpAttrs(multi ? 'all' : 1) : ''}>
      <div class="qty${multi ? ' qtap' : ''}${m.rem > 1 ? ' multi' : ''}" ${multi ? `${bumpAttrs(1)} title="Tap to clear 1"` : ''}><span>${m.rem > 0 ? m.rem : '✓'}${m.rem > 0 && m.rem !== m.total ? `<small>/${m.total}</small>` : ''}</span>${multi ? '<em>−1</em>' : ''}</div>
      <div><div class="iname">${isNew(it.id) ? '<span class="newtag">NEW</span>' : ''}${name}</div>${modsHtml(it)}${it.note ? `<div class="inote">“${esc(it.note)}”</div>` : ''}${m.status ? `<div class="istatus">${m.status}</div>` : ''}</div>
      <div class="iright">${showPack(it) ? `<span class="pack ${it.pack === 'BOX' ? 'BOX' : 'PLATE'}">${packLabel(it.pack)}</span>` : ''}${kind === 'station' ? dots(m.doneCount, m.total) : ''}</div>
    </li>`;
  }

  // ------------------------------------------------------------------ models per screen
  function sortOrders(list, p) {
    const by = (a, b) => new Date(a.o.received_at) - new Date(b.o.received_at);
    list.sort(by);
    if (p.sort === 'newest') list.reverse();
    if (p.sort === 'online') list.sort((a, b) => (b.o.is_online - a.o.is_online) || by(a, b));
    if (p.sort === 'ready') list.sort((a, b) => ((b.o.status === 'at_window') - (a.o.status === 'at_window')) || by(a, b));
    return list;
  }
  function stationModel(stationId, p) {
    const out = [];
    for (const o of st.orders) {
      if (o.status === 'completed') continue;
      const all = (st.itemsByOrder.get(o.id) || []).filter((i) => !i.removed);
      const mine = all.filter((i) => i.station_id === stationId);
      const pending = mine.filter((i) => i.qty_prep < i.qty);
      if (!pending.length) continue;
      if (o.status === 'cancelled' && !showCancelled(o)) continue;
      out.push({ o, items: mine, pending, others: all.filter((i) => i.station_id !== stationId && !i.no_prep).length });
    }
    return sortOrders(out, p);
  }
  function windowModel(p) {
    const out = [];
    for (const o of st.orders) {
      if (o.status === 'completed' || o.status === 'ready') continue;
      if (o.status === 'cancelled' && !showCancelled(o)) continue;
      // items with no station don't go through the window (they're ready at the front counter)
      const items = (st.itemsByOrder.get(o.id) || []).filter((i) => !i.removed && (i.station_id || i.no_prep) && !i.skip_window);
      if (!items.some((i) => i.qty_window < i.qty)) continue;
      if (o.status !== 'cancelled' && !items.some((i) => i.qty_prep > i.qty_window)) continue;   // nothing pushed yet
      out.push({ o, items, pending: items.filter((i) => i.qty_prep > i.qty_window) });
    }
    return sortOrders(out, p);
  }
  function frontModel(p) {
    const out = [];
    for (const o of st.orders) {
      if (o.status === 'completed') continue;
      if (o.status === 'cancelled' && !showCancelled(o)) continue;
      const items = (st.itemsByOrder.get(o.id) || []).filter((i) => !i.removed && !i.hand_over);   // event-station items are handed over there
      if (!items.length || (o.status !== 'cancelled' && items.every((i) => i.qty_front >= i.qty))) continue;   // nothing for the front counter
      out.push({ o, items });
    }
    return sortOrders(out, p);
  }

  // ------------------------------------------------------------------ ticket card
  function ticket(m, kind, ctx) {
    const { o } = m, th = ctx.th, cancelled = o.status === 'cancelled';
    const ageCls = K.ageClass(o.received_at, th);
    const allReady = (kind === 'window' && o.status === 'at_window') || (kind === 'front' && o.status === 'ready');
    const partReady = kind === 'front' && !allReady && !cancelled && K.pickup(o).collectable > 0;
    let foot = '';
    if (cancelled) foot = `<button class="btn" data-act="dismiss" data-order="${o.id}">Dismiss</button>`;
    else if (kind === 'station') {
      const n = m.pending.reduce((a, i) => a + i.qty - i.qty_prep, 0);
      foot = `<button class="btn ok" data-act="order" data-order="${o.id}" data-stage="prep">DONE ✓ ${n > 1 ? `(${n})` : ''}</button>`;
    } else if (kind === 'window') {
      const n = m.pending.reduce((a, i) => a + i.qty_prep - i.qty_window, 0);
      foot = allReady
        ? `<button class="btn ok" data-act="order" data-order="${o.id}" data-stage="window">FINISH ORDER ✓</button>`
        : n ? `<button class="btn" data-act="order" data-order="${o.id}" data-stage="window">Finish ready (${n})</button>`
          : `<button class="btn" disabled>Waiting on kitchen</button>`;
      foot += `<button class="btn menu-btn" data-act="force" data-order="${o.id}" data-stage="window" title="More">⋮</button>`;
    } else {
      const pk = K.pickup(o);
      foot = o.status === 'ready'
        ? `<button class="btn ok" data-act="order" data-order="${o.id}" data-stage="front">COLLECTED ✓</button>`
        : pk.collectable ? `<button class="btn ok" data-act="handover" data-order="${o.id}">Hand over ready (${pk.collectable})</button>`
          : `<button class="btn" disabled>${o.status === 'at_window' ? 'At window' : 'In kitchen'}</button>`;
      foot += `<button class="btn menu-btn" data-act="force" data-order="${o.id}" data-stage="front" title="More">⋮</button>`;
    }
    const items = visibleItems(m, kind, ctx.p);
    const hasNew = m.items.some((i) => isNew(i.id));
    const uc = kind === 'front' && uncollected(o);
    const packs = new Set(m.items.filter((i) => !i.removed && showPack(i)).map((i) => (i.pack === 'BOX' ? 'BOX' : 'PLATE')));
    const onePack = packs.size <= 1;     // every item is dine-in (or every item take away): the order badge already says it
    return `<div class="ticket ${onePack ? 'one-pack' : ''} ${hasNew ? 'has-new' : ''} ${uc ? 'uncollected' : ''} ${o.is_online ? 'online' : ''} ${ageCls ? 'st-' + ageCls : ''} ${allReady ? 'all-ready' : ''} ${partReady ? 'part-ready' : ''} ${cancelled ? 'cancelled' : ''} ${ctx.fresh.has(o.id) ? 'new-flash' : ''}" data-order="${o.id}">
      ${head(o, th)}${uc ? `<div class="uc-badge">⚠ Not collected · ready for <span data-since="${esc(readySince(o))}">${K.mmss(uc)}</span></div>` : ''}${badges(o)}${o.note ? `<div class="t-note">${esc(o.note)}</div>` : ''}
      <ul class="t-items">${items.map((it) => itemRow(o, it, kind, cancelled)).join('')}${kind === 'front' && !cancelled ? pendingRows(o, m.items) : ''}${!items.length && !(kind === 'front' && m.items.some((i) => i.qty_window < i.qty)) ? '<li class="t-other" style="padding:6px">Nothing ready yet</li>' : ''}</ul>
      ${kind === 'station' && ctx.p.others && m.others ? `<div class="t-other">+ ${m.others} item(s) at other stations</div>` : ''}
      ${kind === 'front' && !cancelled ? frontExtra(o) : ''}
      <div class="t-foot">${foot}</div></div>`;
  }
  function frontExtra(o) {
    const pk = K.pickup(o);
    if (pk.allReady || !pk.readyOrDone) return '';
    return `<div class="t-other"><b style="color:var(--warn)">${pk.readyOrDone} of ${pk.total} ready</b></div>`;
  }
  // front counter "Preparing" side: compact card per order so many orders fit, names still large
  function prepCard(m, ctx) {
    const { o } = m, cancelled = o.status === 'cancelled', ageCls = K.ageClass(o.received_at, ctx.th);
    const its = m.items;
    const done = its.reduce((a, i) => a + i.qty_front, 0), total = its.reduce((a, i) => a + i.qty, 0);
    const line = (i) => {
      const ready = i.qty_window - i.qty_front, rem = i.qty - i.qty_front;
      if (rem <= 0) return '';
      const st = ready > 0 && ready >= rem ? '<span class="pc-ok">✓ ready</span>' : ready > 0 ? `<span class="pc-ok">✓ ${ready} ready</span> · ${whereIs(i)}` : whereIs(i);
      return `<div class="pc-it"><span class="pc-q${rem > 1 ? ' multi' : ''}">${rem}×</span><span class="pc-n">${esc(i.item_name)}${i.variation_name ? ` <span class="ivar">· ${esc(i.variation_name)}</span>` : ''}<span class="pc-s">${st}</span></span></div>`;
    };
    return `<div class="pcard ${o.is_online ? 'online' : ''} ${ageCls ? 'st-' + ageCls : ''} ${cancelled ? 'cancelled' : ''} ${ctx.fresh.has(o.id) ? 'new-flash' : ''}" data-order="${o.id}">
      <div class="pc-h">${onoHtml(o)}${whoHtml(o)}<span class="grow"></span>${timerHtml(o.received_at, ctx.th)}
        <button class="iconbtn sm" data-act="${cancelled ? 'dismiss' : 'force'}" data-order="${o.id}" data-stage="front" title="${cancelled ? 'Dismiss' : 'More'}">${cancelled ? '✕' : '⋮'}</button></div>
      <div class="pc-b">${badges(o)}</div>
      ${its.map(line).join('')}
      ${done ? `<div class="pc-s" style="margin-top:4px">${done} of ${total} collected</div>` : ''}</div>`;
  }
  // where an item is when it isn't at the front yet
  function whereIs(it) {
    const stn = esc(K.stationById(it.station_id)?.name || 'kitchen');
    if (!it.station_id && !it.no_prep) return 'No station set';
    if (it.qty_prep > it.qty_window) return 'At window — being finished';
    if (it.skip_window) return `Making at ${stn} · comes straight here`;
    return it.no_prep ? 'At window' : `Making at ${stn}${it.qty > 1 ? ` (${it.qty_prep}/${it.qty} made)` : ''}`;
  }
  // front counter: items still to come, same size as ready items (faded, not tappable)
  function pendingRows(o, items) {
    return items.filter((it) => it.qty_window < it.qty).map((it) => `<li class="item waiting pending">
      <div class="qty${it.qty - it.qty_window > 1 ? ' multi' : ''}"><span>${it.qty - it.qty_window}</span></div>
      <div><div class="iname">${esc(it.item_name)}${it.variation_name ? ` <span class="ivar">· ${esc(it.variation_name)}</span>` : ''}</div>${modsHtml(it)}${it.note ? `<div class="inote">“${esc(it.note)}”</div>` : ''}<div class="istatus">${whereIs(it)}</div></div>
      <div class="iright">${showPack(it) ? `<span class="pack ${it.pack === 'BOX' ? 'BOX' : 'PLATE'}">${packLabel(it.pack)}</span>` : ''}</div></li>`).join('');
  }
  function listRow(m, kind, ctx) {
    const { o } = m, ageCls = K.ageClass(o.received_at, ctx.th), cancelled = o.status === 'cancelled';
    const t = ticket(m, kind, ctx);
    const foot = t.match(/<div class="t-foot">([\s\S]*)<\/div><\/div>$/)?.[1] || '';
    return `<div class="lrow ${m.items.some((i) => isNew(i.id)) ? 'has-new' : ''} ${o.is_online ? 'online' : ''} ${ageCls ? 'st-' + ageCls : ''}" data-order="${o.id}">
      <div class="lhead">${onoHtml(o)}${timerHtml(o.received_at, ctx.th)}${badges(o).replace('t-sub', 'mods')}</div>
      <ul class="t-items litems" style="padding:0">${visibleItems(m, kind, ctx.p).map((it) => itemRow(o, it, kind, cancelled)).join('')}${kind === 'front' && !cancelled ? pendingRows(o, m.items) : ''}</ul>
      <div class="row">${foot}</div></div>`;
  }
  // Keep tiles where they are while staff tap: existing tiles never move, new ones join at the end, and a
  // finished tile leaves a faded "done" placeholder for a moment so the next tile doesn't slide under the finger.
  const GHOST_MS = 2500;
  function stableOrder(ctx, slot, keys, firstSort) {
    const S = ctx[slot] || (ctx[slot] = { order: null, ghosts: new Map() });
    const now = Date.now(), have = new Set(keys);
    if (!S.order) S.order = [...keys].sort(firstSort);
    else {
      S.order.forEach((k) => { if (!have.has(k) && !S.ghosts.has(k) && S.last && S.last.has(k)) S.ghosts.set(k, now + GHOST_MS); });
      for (const [k, until] of S.ghosts) if (until <= now || have.has(k)) S.ghosts.delete(k);
      S.order = S.order.filter((k) => have.has(k) || S.ghosts.has(k));
      S.order.push(...keys.filter((k) => !S.order.includes(k)).sort(firstSort));
    }
    S.last = have;
    if (S.ghosts.size && !S.timer) S.timer = setTimeout(() => { S.timer = null; if (K.curCtx === ctx && K.$('#wrap')) drawBoard(ctx); }, GHOST_MS + 50);
    return S.order.map((k) => ({ key: k, ghost: !have.has(k) }));
  }
  // Item summary: kitchen stations (units still to make) and the order window (units ready to finish)
  function summaryView(model, ctx) {
    const win = ctx.kind === 'window', stage = win ? 'window' : 'prep';
    const groups = new Map();
    model.forEach((m) => (win ? m.items : m.pending).forEach((it) => {
      if (m.o.status === 'cancelled') return;
      const rem = win ? it.qty_prep - it.qty_window : it.qty - it.qty_prep;
      if (rem <= 0) return;
      const key = it.item_name + '|' + (it.variation_name || '');
      if (!groups.has(key)) groups.set(key, { name: it.item_name, variation: it.variation_name, total: 0, rows: [] });
      const g = groups.get(key); g.total += rem; g.rows.push({ o: m.o, it, rem });
    }));
    groups.forEach((g) => g.rows.sort((a, b) => new Date(a.o.received_at) - new Date(b.o.received_at)));   // oldest order first
    const oldest = (k) => new Date(groups.get(k).rows[0].o.received_at).getTime();
    const seq = stableOrder(ctx, 'sumOrder', [...groups.keys()], (a, b) => oldest(a) - oldest(b));
    if (!seq.length) return empty();
    ctx.ghostNames = ctx.ghostNames || {};
    groups.forEach((g, k) => { ctx.ghostNames[k] = g.name + (g.variation ? ' · ' + g.variation : ''); });
    return seq.map(({ key, ghost }) => ghost ? `<div class="sgroup ghost"><div class="shead"><span class="n">✓</span><span class="nm">${esc(ctx.ghostNames[key] || '')}</span><span class="muted">done</span></div></div>` : groups.get(key)).map((g) => typeof g === 'string' ? g : `
      <div class="sgroup ${g.rows.some((r) => isNew(r.it.id)) ? 'has-new' : ''}"><div class="shead"><span class="n">${g.total}</span><span class="nm">${esc(g.name)}${g.variation ? ` · ${esc(g.variation)}` : ''}</span>
        <button class="btn ok bump1" data-act="bump" data-sig="b1:${esc(g.name)}|${esc(g.variation || '')}" data-item="${g.rows[0].it.id}" data-stage="${stage}" data-n="1" title="${win ? 'Finish' : 'Push'} one of this item, oldest order first">${win ? 'Finish 1' : 'Bump 1'} · ${esc(ono(g.rows[0].o))}</button></div>
        <div class="chips">${g.rows.map((r) => {
          const mods = (r.it.modifiers || []).filter((x) => !PACK_WORDS.test(String(x).trim()));
          return `<div role="button" class="chip ${isNew(r.it.id) ? 'is-new' : ''} ${r.o.is_online ? 'online' : ''} ${K.ageClass(r.o.received_at, ctx.th)}" data-act="bump" data-item="${r.it.id}" data-stage="${stage}" data-n="all">
            <span class="c1">${isNew(r.it.id) ? '<span class="newtag">NEW</span>' : ''}${esc(ono(r.o))} ${r.rem > 1 ? `<span class="qty qtap cq" data-act="bump" data-item="${r.it.id}" data-stage="${stage}" data-n="1" title="Tap to clear 1"><span>×${r.rem}</span><em>−1</em></span>` : '× 1'}</span>
            <span class="c2">${timerHtml(r.o.received_at, ctx.th).replace('class="timer', 'class="')}${showPack(r.it) ? ' · ' + packLabel(r.it.pack) : ''}</span>
            ${mods.length || r.it.note ? `<span class="cmods">${mods.map((x) => `<span class="cmod">${esc(x)}</span>`).join('')}${r.it.note ? `<span class="cmod note">“${esc(r.it.note)}”</span>` : ''}</span>` : ''}</div>`;
        }).join('')}</div></div>`).join('');
  }
  // ---- Make line (window): one row per unit, grouped by item, oldest order first.
  // Units the station has finished are bright and come first ("ready to dress");
  // units still cooking are shown faded underneath so the window sees what's coming.
  function makeLineView(model, ctx) {
    const groups = new Map();
    const remainingOf = (o) => liveItems(o).reduce((a, i) => a + Math.max(0, i.qty - i.qty_window), 0);
    model.forEach((m) => {
      if (m.o.status === 'cancelled') return;
      m.items.forEach((it) => {
        const ready = it.qty_prep - it.qty_window;
        const cooking = it.qty - it.qty_prep;
        if (ready <= 0 && cooking <= 0) return;
        const key = it.item_name + '|' + (it.variation_name || '');
        if (!groups.has(key)) groups.set(key, { name: it.item_name, variation: it.variation_name, ready: [], cooking: [], nReady: 0, nCooking: 0, oldest: m.o.received_at });
        const g = groups.get(key);
        if (ready > 0) { g.ready.push({ o: m.o, it, n: ready, last: remainingOf(m.o) <= ready }); g.nReady += ready; }
        if (cooking > 0) g.nCooking += cooking;   // still cooking: counted, not listed
      });
    });
    const ready = [...groups.values()].filter((g) => g.nReady > 0);
    const cookingOnly = [...groups.values()].filter((g) => !g.nReady && g.nCooking);
    const comingLine = '';   // shown in the "Still in the kitchen" strip at the top instead
    if (!ready.length) return empty(cookingOnly.length ? 'Nothing ready yet' : 'All caught up') + comingLine;
    groups.clear(); ready.forEach((g) => groups.set(g.name + '|' + (g.variation || ''), g));
    const byAge = (x, y) => new Date(x.o.received_at) - new Date(y.o.received_at);
    const sorted = [...groups.values()].sort((a, b) => ((b.nReady > 0) - (a.nReady > 0)) || (new Date(a.oldest) - new Date(b.oldest)));
    const modsOf = (it) => (it.modifiers || []).filter((x) => !PACK_WORDS.test(String(x).trim()));
    const detail = (it) => {
      const mods = modsOf(it);
      return `${showPack(it) ? `<span class="pack ${it.pack === 'BOX' ? 'BOX' : 'PLATE'}">${packLabel(it.pack)}</span>` : ''}
        <span class="mdet">${mods.map((x) => `<span class="mod ${modClass(x)}">${esc(x)}</span>`).join('')}${it.note ? `<span class="inote">“${esc(it.note)}”</span>` : ''}${!mods.length && !it.note ? '<span class="faint">no changes</span>' : ''}</span>`;
    };
    const stName = (it) => esc(K.stationById(it.station_id)?.name || 'kitchen');
    return sorted.map((g) => {
      g.ready.sort(byAge); g.cooking.sort(byAge);
      let rows;
      if (ctx.p.batch) {
        const sig = new Map();
        [...g.ready, ...g.cooking].forEach((r) => {
          const k = [r.waiting ? 'w' : 'r', r.it.pack, ...modsOf(r.it).sort(), r.it.note || ''].join('|');
          if (!sig.has(k)) sig.set(k, { it: r.it, parts: [], n: 0, waiting: !!r.waiting });
          const x = sig.get(k); x.parts.push(r); x.n += r.n;
        });
        rows = [...sig.values()].map((x) => `<button class="mrow ${x.waiting ? 'waiting' : ''} ${x.parts.some((r) => r.o.is_online) ? 'online' : ''}" data-act="batch" data-items="${x.parts.map((r) => r.it.id + ':' + r.n).join('|')}" ${x.waiting ? 'data-force="1"' : ''}>
            <span class="mqty">${x.n}×</span><span class="mbody">${detail(x.it)}${x.waiting ? `<span class="pill badge-walkin">cooking · ${stName(x.it)}</span>` : ''}
            <span class="mords">${x.parts.map((r) => `<span class="pill ${r.last ? 'badge-online' : 'badge-walkin'}">${esc(ono(r.o))}${r.n > 1 ? ' ×' + r.n : ''}${r.last ? ' · LAST' : ''}</span>`).join(' ')}</span></span>
            ${timerHtml(x.parts[0].o.received_at, ctx.th)}</button>`).join('');
      } else {
        const one = (r) => `<button class="mrow ${r.o.is_online ? 'online' : ''}" data-act="bump" data-item="${r.it.id}" data-stage="window" data-n="all">
            ${r.n > 1 ? `<span class="qty qtap mq" data-act="bump" data-item="${r.it.id}" data-stage="window" data-n="1" title="Tap to clear 1"><span>${r.n}</span><em>−1</em></span>` : '<span class="qty mq"><span>1</span></span>'}
            <span class="mono">${esc(ono(r.o))}${r.o.customer_name && !byName(r.o) ? `<small>${esc(r.o.customer_name)}</small>` : ''}</span>
            <span class="mbody">${detail(r.it)}${r.last ? '<span class="pill badge-online lastflag">LAST ITEM · order complete</span>' : ''}</span>
            ${timerHtml(r.o.received_at, ctx.th)}</button>`;
        rows = g.ready.map(one).join('');
      }
      const first = g.ready[0] || g.cooking[0];
      return `<div class="mgroup"><div class="mhead"><span class="n">${g.nReady}</span><span class="nm">${esc(g.name)}${g.variation ? ` · ${esc(g.variation)}` : ''}
          <small class="muted" style="display:block;font-weight:600">${g.nReady} ready${g.nCooking ? ` · ${g.nCooking} cooking` : ''}</small></span>
        ${g.nReady ? `<button class="btn ok bump1" data-act="bump" data-sig="w1:${esc(g.name)}|${esc(g.variation || '')}" data-item="${first.it.id}" data-stage="window" data-n="1" title="Finish one of this item, oldest order first">Finish 1 · ${esc(ono(first.o))}</button>` : ''}</div>
        <div class="mrows">${rows}</div></div>`;
    }).join('') + comingLine;
  }
  const empty = (txt = 'All caught up') => `<div class="empty"><div class="big">✓</div>${txt}</div>`;

  function allDay(model, kind) {
    const t = new Map();
    model.forEach((m) => {
      if (m.o.status === 'cancelled') return;
      m.items.forEach((it) => {
        const n = kind === 'station' ? it.qty - it.qty_prep : it.qty_prep - it.qty_window;
        if (n > 0) t.set(it.item_name, (t.get(it.item_name) || 0) + n);
      });
    });
    return `<h4>All-day count</h4>${[...t.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="allday"><span>${esc(k)}</span><b>${v}</b></div>`).join('') || '<div class="muted">Nothing waiting</div>'}`;
  }

  // ------------------------------------------------------------------ screen frame
  function screen(r, kind) {
    const station = kind === 'station' ? K.stationById(r.arg) : null;
    if (kind === 'station' && !station) { location.hash = '#/'; return; }
    const key = kind === 'station' ? 'station:' + station.id : kind;
    const p = K.prefs(key, { ...DEFAULTS, layout: LAYOUTS[kind][0][0] });
    if (p.alert == null) p.alert = kind === 'station' ? 'tap' : 'off';   // flashing new-order banner: on for kitchen stations
    if (kind === 'front' && p.splitV !== 1) { p.layout = 'columns'; p.splitV = 1; K.savePrefs(key, p); }   // new split view, once
    K.applyTheme(p);
    const title = station ? station.name : kind === 'window' ? 'Order handling window' : 'Front counter';
    const colour = station ? station.colour : kind === 'window' ? 'var(--ok)' : 'var(--info)';
    const stageOf = { station: 'prep', window: 'window', front: 'front' }[kind];
    const ctx = { kind, station, key, p, stage: stageOf, seen: null, fresh: new Set() };
    K.curCtx = ctx;
    K.screenCtx = ctx;

    document.getElementById('app').innerHTML = `
      <div class="topbar">
        <a class="iconbtn" href="#/" title="Home">←</a>
        <div class="title"><span class="swatch" style="background:${esc(colour)}"></span>${esc(title)}</div>
        <span class="stat" id="stats"></span>
        <span class="grow"></span>
        <span class="conn ${st.connected ? '' : 'off'}" title="Live connection"></span>
        <span class="clock"></span>
        <button class="iconbtn undo-btn" id="undo" data-top="undo" hidden title="Undo your last push on this screen"></button>
        <button class="iconbtn" data-top="recall" title="Recall a bumped item">↺ Recall</button>
        <button class="iconbtn" data-top="help" title="How to use this screen">?</button>
        ${kind !== 'front' ? '<button class="iconbtn" data-top="avail" title="Item availability — switch items on / sold out">Sold out</button>' : ''}
        <button class="iconbtn" data-top="settings" title="Layout & display">⚙</button>
        <button class="iconbtn" data-top="fs" title="Full screen">⛶</button>
      </div>
      <div id="banner"></div>
      <div id="wrap"></div>
      ${api.mode === 'demo' ? '<div class="demo-flag">DEMO</div>' : ''}`;

    K.$('.topbar').onclick = (e) => {
      const b = e.target.closest('[data-top]'); if (!b) return;
      const a = b.dataset.top;
      if (a === 'fs') { const on = !document.fullscreenElement; on ? document.documentElement.requestFullscreen?.().catch(() => {}) : document.exitFullscreen(); ss('kds-fs', on ? '1' : '0'); }
      if (a === 'settings') settingsDrawer(ctx);
      if (a === 'recall') recallDrawer(ctx);
      if (a === 'undo') doUndo(ctx);
      if (a === 'help') helpDrawer(ctx);
      if (a === 'avail') location.hash = `#/availability${station ? '?station=' + station.id : ''}`;
    };
    let down = null;
    const wrapEl = K.$('#wrap');
    wrapEl.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: Date.now() }; }, { passive: true });
    K.$('#wrap').onclick = (e) => {
      // ignore taps that were really a scroll: finger moved, or the screen was still scrolling
      const moved = down && Date.now() - down.t < 3000 && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 14;
      down = null;
      if (moved && e.target.closest('[data-act]')) { e.stopPropagation(); return; }
      const ft = e.target.closest('[data-ftab]');
      if (ft) { p.ftab = ft.dataset.ftab; K.savePrefs(key, p); window.scrollTo(0, 0); drawBoard(ctx); return; }
      onAction(e, ctx);
    };
    K.$('#banner').onclick = (e) => {
      if (e.target.closest('[data-act="shelf"]')) return onAction(e, ctx);   // event station pickup shelf
      if (e.target.closest('[data-refack]')) { refundAck(ctx, true); drawBoard(ctx); }   // refund alert seen
    };
    startOverlay(ctx);
    drawBoard(ctx);
    clearInterval(K._undoTick); K._undoTick = setInterval(() => { if (K.curCtx === ctx) paintUndo(ctx); }, 5000);
    try { if (!localStorage.getItem('kds.help.' + kind)) { localStorage.setItem('kds.help.' + kind, '1'); setTimeout(() => { if (!document.querySelector('.start')) helpDrawer(ctx); }, 1500); } } catch (_) {}
  }

  // never let one bad render freeze a screen: show a note and reload the page by itself
  let renderFailed = 0;
  function drawBoard(ctx) {
    try { drawBoardInner(ctx); renderFailed = 0; }
    catch (e) {
      console.error('KDS render error', e);
      if (++renderFailed >= 2 && !K._healing) {
        K._healing = true;
        const b = K.$('#banner'); if (b) b.innerHTML = '<div class="banner">⚠ Screen problem — refreshing in 5 seconds…</div>';
        setTimeout(() => location.reload(), 5000);
      }
    }
  }
  function drawBoardInner(ctx) {
    paintUndo(ctx);
    const { kind, station, p } = ctx;
    if (!K.$('#wrap')) return;
    ctx.th = K.thresholds(station);
    const model = kind === 'station' ? stationModel(station.id, p) : kind === 'window' ? windowModel(p) : frontModel(p);

    // new-order detection (flash + chime)
    const ids = new Set(model.map((m) => m.o.id));
    ctx.fresh = new Set();
    if (ctx.seen && st.loaded) {
      const fresh = model.filter((m) => !ctx.seen.has(m.o.id) && m.o.status !== 'cancelled');
      fresh.forEach((m) => ctx.fresh.add(m.o.id));
      if (model.some((m) => m.o.status === 'cancelled' && !ctx.seen.has(m.o.id)) && p.sound) K.beep('late', p.vol);
    }
    if (st.loaded) ctx.seen = ids;

    // front counter: reminder tone the moment an order becomes "not collected"
    if (kind === 'front' && st.loaded) {
      const late = new Set(model.filter((m) => uncollected(m.o)).map((m) => m.o.id));
      if (ctx.ucSeen && p.sound !== false && [...late].some((id) => !ctx.ucSeen.has(id))) K.beep('late', p.vol);
      ctx.ucSeen = late;
    }

    // chime for every item that drops onto this screen: new items, extra quantity added to an order,
    // or (window / front) units pushed through from the kitchen
    if (st.loaded) {
      const units = new Map(), online = new Set();
      model.forEach((m) => m.items.forEach((it) => {
        if (m.o.status === 'cancelled') return;
        const n = kind === 'station' ? it.qty : kind === 'window' ? it.qty_prep : it.qty_window;
        units.set(it.id, n); if (m.o.is_online) online.add(it.id);
      }));
      ctx.newAt = ctx.newAt || newAtByKey[ctx.key] || (newAtByKey[ctx.key] = new Map());   // item id → when it dropped in
      if (ctx.units) {
        let dropped = 0, onl = false; const news = [];
        units.forEach((n, id) => {
          const was = ctx.units.get(id) || 0;
          if (n > was) { dropped += n - was; if (online.has(id)) onl = true; ctx.newAt.set(id, Date.now()); news.push({ id, n: n - was }); }
        });
        if (dropped && p.sound !== false) K.beep(onl ? 'online' : 'new', p.vol);
        if (news.length) newOrderAlert(ctx, news);
      }
      ctx.units = units;
      // NEW tag lasts 2 minutes, or until the item is bumped off this screen
      const keepMs = 120e3;
      ctx.newAt.forEach((t, id) => { if (Date.now() - t > keepMs || !units.has(id)) ctx.newAt.delete(id); });
      curNew = ctx.newAt;
      const off = K.$('.sound-off');
      if (p.sound !== false && !K.audioOn()) { if (!off) K.$('.topbar .clock')?.insertAdjacentHTML('beforebegin', '<button class="iconbtn sound-off" title="Tap to turn sound on">🔇 Tap for sound</button>'); }
      else if (off) off.remove();
    }

    // stats
    const units = model.reduce((a, m) => a + m.items.reduce((b, it) => b + Math.max(0,
      kind === 'station' ? it.qty - it.qty_prep : kind === 'window' ? it.qty_prep - it.qty_window : it.qty_window - it.qty_front), 0), 0);
    const late = model.filter((m) => Date.now() - new Date(m.o.received_at) >= ctx.th.late && m.o.status !== 'cancelled').length;
    K.$('#stats').innerHTML = `Orders <b>${model.length}</b> · Items <b>${units}</b>${late ? ` · <span style="color:var(--late)">Late <b style="color:var(--late)">${late}</b></span>` : ''}${kind === 'front' ? ` · Ready <b style="color:var(--ok)">${model.filter((m) => m.o.status === 'ready').length}</b>` : ''}`;

    // banners: unavailable items for this station
    let banner = '';
    if (kind === 'station') {   // sold-out list only on kitchen stations (not the window or front counter)
      // only items managed in Menu control (they have a café stock count) and switched off there — one name per item
      const seen = new Set();
      const off = st.cfg.catalog.filter((c) => !c.available && !c.is_deleted && (!('stock_qty' in c) || c.stock_qty != null)
        && (!station || routeOf(c) === station.id) && !seen.has(c.item_name) && seen.add(c.item_name));
      if (off.length) banner = `<div class="banner"><span>Sold out:</span> ${off.slice(0, 12).map((c) => `<span class="pill badge-cancel">${esc(c.item_name)}</span>`).join(' ')}${off.length > 12 ? ` +${off.length - 12} more` : ''}</div>`;
    }
    if (K.offline) {
      const at = K.cacheAt ? new Date(K.cacheAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      const q = K.queueSize ? K.queueSize() : 0;
      banner += K.relayOk
        ? `<div class="banner offline-banner">📴 <b>BACKUP MODE</b> — the main database is down. Screens are linked through the backup and new orders come straight from Square. ${q ? `${q} push${q > 1 ? 'es' : ''} will be saved to the database when it's back.` : ''}</div>`
        : `<div class="banner offline-banner">📴 <b>OFFLINE</b> — finish the orders on screen (saved ${esc(at)}). New orders won't show until the connection is back. ${q ? `<b>${q}</b> push${q > 1 ? 'es' : ''} saved on this tablet — sent automatically when back online.` : 'Pushes are saved on this tablet and sent automatically.'}</div>`;
    } else if (!st.connected) banner += '<div class="banner">⚠ Connection lost — retrying. New orders may be delayed.</div>';
    banner += refundHtml(ctx, kind, station);
    if (kind === 'station' && station && station.hands_over) banner += shelfHtml(station);
    K.$('#banner').innerHTML = banner;

    let html;
    if (!st.loaded) html = '<div class="board"><div class="empty"><div class="big">⏳</div>Loading orders…</div></div>';
    else if (kind === 'front' && p.layout === 'columns') {
      // two tabs, one full screen each: "Now serving" (ready to hand over) and "Preparing" (still in the kitchen)
      const prepRows = model.filter((m) => m.o.status !== 'ready' && (m.o.status === 'cancelled' || !K.pickup(m.o).collectable));
      const rows = model.filter((m) => m.o.status === 'ready' || (m.o.status !== 'cancelled' && K.pickup(m.o).collectable));
      const late = rows.filter((m) => uncollected(m.o)).sort((a, b) => uncollected(b.o) - uncollected(a.o)), rest = rows.filter((m) => !uncollected(m.o));
      const tab = p.ftab === 'prep' ? 'prep' : 'serving';
      const readyIds = rows.map((m) => m.o.id);
      if (!ctx.seenReady) ctx.seenReady = new Set(readyIds);
      if (tab === 'serving') { ctx.seenReady = new Set(readyIds); ctx.flashServe = false; }
      else if (readyIds.some((id) => !ctx.seenReady.has(id))) ctx.flashServe = true;     // something new is ready while looking at Preparing
      const fs = p.size === 's' ? '.9em' : p.size === 'l' ? '1.1em' : '1em';
      const tabs = `<div class="ftabs">
        <button data-ftab="serving" class="ft-serve ${tab === 'serving' ? 'on' : ''} ${ctx.flashServe ? 'flash' : ''}">✅ Now serving <b>${rows.length}</b>${late.length ? `<span class="ft-late">⚠ ${late.length} not collected</span>` : ''}${ctx.flashServe ? '<span class="ft-new">NEW READY</span>' : ''}</button>
        <button data-ftab="prep" class="ft-prep ${tab === 'prep' ? 'on' : ''}">🍳 Preparing <b>${prepRows.length}</b></button></div>`;
      const body = tab === 'prep'
        ? `<div class="col prep one"><div class="pgrid">${prepRows.map((m) => prepCard(m, ctx)).join('') || '<div class="muted" style="padding:16px">Nothing in the kitchen</div>'}</div></div>`
        : `<div class="col ready one"><div class="colkey-row"><small class="colkey"><span class="k part"></span>part ready <span class="k all"></span>all ready</small></div><div class="stack">
            ${late.length ? `<div class="uc-head">⚠ Not collected — ${ucMin()}+ min · call again / buzz <span class="pill badge-cancel">${late.length}</span></div>${late.map((m) => ticket(m, kind, ctx)).join('')}` : ''}
            ${rest.map((m) => ticket(m, kind, ctx)).join('') || (late.length ? '' : '<div class="muted" style="padding:16px">Nothing ready right now</div>')}</div></div>`;
      // the more orders on the open tab, the smaller each card, so more fit on the screen
      const n = tab === 'prep' ? prepRows.length : rows.length;
      const dens = n <= 8 ? 2 : n <= 14 ? 3 : 4;      // always the compact cards (the big size only fitted 3 across)
      html = `<div class="ftab-wrap dens-${dens}" style="font-size:${fs}">${tabs}${body}</div>`;
    } else if (p.layout === 'makeline' && kind === 'window') {
      html = `<div class="board makeline">${makeLineView(model, ctx)}</div>`;
    } else if (p.layout === 'summary' && (kind === 'station' || kind === 'window')) {
      html = `<div class="board tickets size-${p.size === 's' ? 'm' : 'l'}">${summaryView(model, ctx)}</div>`;
    } else if (p.layout === 'list') {
      // rows stay put while tapping; a finished order leaves a short "done" placeholder
      const byId = new Map(model.map((m) => [m.o.id, m])), pos = new Map(model.map((m, i) => [m.o.id, i]));
      const seq = stableOrder(ctx, 'listOrder', model.map((m) => m.o.id), (a, b) => pos.get(a) - pos.get(b));
      ctx.ghostNo = ctx.ghostNo || {}; model.forEach((m) => { ctx.ghostNo[m.o.id] = ono(m.o); });
      html = `<div class="board list">${seq.map(({ key, ghost }) => ghost ? `<div class="lrow ghost"><div class="lhead"><span class="ono">${esc(ctx.ghostNo[key] || '')}</span></div><div class="muted">✓ done</div></div>` : listRow(byId.get(key), kind, ctx)).join('') || empty()}</div>`;
    } else {
      html = `<div class="board ${p.layout === 'rail' ? 'rail' : 'tickets'} size-${p.size}">${model.map((m) => ticket(m, kind, ctx)).join('') || empty()}</div>`;
    }
    if (kind === 'window' && st.loaded) html = comingStrip(ctx, model.length) + html;
    const side = p.sidebar && kind !== 'front';
    // remember where every scrolling area was, so pushing an item never jumps the screen
    const wrap = K.$('#wrap'), sel = '.col, .pgrid, .coming-grid, .board, .stack, .coming-row';
    const keep = [...wrap.querySelectorAll(sel)].map((el) => [el.className.split(' ').slice(0, 2).join('.'), el.scrollTop, el.scrollLeft]);
    const winY = window.scrollY, wrapY = wrap.scrollTop;
    wrap.className = side ? 'with-side' : '';
    wrap.innerHTML = html + (side ? `<aside class="sidebar">${allDay(model, kind)}</aside>` : '');
    const now = [...wrap.querySelectorAll(sel)], used = new Set();
    keep.forEach(([k, t, l]) => {
      const el = now.find((x, i) => !used.has(i) && x.className.split(' ').slice(0, 2).join('.') === k && (used.add(i), true));
      if (el) { el.scrollTop = t; el.scrollLeft = l; }
    });
    wrap.scrollTop = wrapY; if (window.scrollY !== winY) window.scrollTo(0, winY);
  }

  // Window: orders still being made at the stations. They move up into the main area as soon as a
  // station taps items done, so the window always sees what's coming (and why the screen may be empty).
  function comingStrip(ctx, shown) {
    const list = [];
    let blocked = 0;
    for (const o of st.orders) {
      if (['completed', 'ready', 'cancelled'].includes(o.status)) continue;
      // every item that hasn't reached the window yet (and isn't ready at the front already)
      const its = liveItems(o).filter((i) => i.qty_prep < i.qty && i.qty_window < i.qty);
      if (its.length) list.push({ o, its });
      blocked += its.filter((i) => i.skip_window || (!i.station_id && !i.no_prep)).length;
    }
    list.sort((a, b) => new Date(a.o.received_at) - new Date(b.o.received_at));
    if (!list.length) return '';
    const units = list.reduce((a, x) => a + x.its.reduce((b, i) => b + i.qty - i.qty_prep, 0), 0);
    const tag = (i) => i.skip_window ? `<span class="ctag">skips window</span> making at ${esc(K.stationById(i.station_id)?.name || 'kitchen')}` : (!i.station_id && !i.no_prep) ? '<span class="ctag">no station</span>' : `Making at ${esc(K.stationById(i.station_id)?.name || 'kitchen')}${i.qty > 1 ? ` (${i.qty_prep}/${i.qty} made)` : ''}`;
    const note = (blocked ? `<div class="coming-note warn">⚠ Items tagged <b>skips window</b> or <b>no station</b> will not come to this screen — change them in <b>Admin → Item routing</b>.</div>` : '')
      + (!shown ? `<div class="coming-note">Items appear here as soon as a station taps them <b>done</b> on its KDS screen.</div>` : '');
    if (ctx.p.coming === false || ctx.p.coming === 'false') return note ? `<div class="coming">${note}</div>` : '';
    return `<div class="coming"><div class="coming-h">Still in the kitchen <span class="pill badge-walkin">${list.length} order${list.length > 1 ? 's' : ''} · ${units} item${units > 1 ? 's' : ''}</span></div>
      <div class="pgrid coming-grid">${list.map(({ o, its }) => `<div class="pcard ${o.is_online ? 'online' : ''} ${K.ageClass(o.received_at, ctx.th) ? 'st-' + K.ageClass(o.received_at, ctx.th) : ''}">
        <div class="pc-h">${onoHtml(o)}${whoHtml(o)}<span class="grow"></span>${timerHtml(o.received_at, ctx.th)}</div>
        ${its.map((i) => `<div class="pc-it"><span class="pc-q${i.qty - i.qty_prep > 1 ? ' multi' : ''}">${i.qty - i.qty_prep}×</span><span class="pc-n">${esc(i.item_name)}${i.variation_name ? ` <span class="ivar">· ${esc(i.variation_name)}</span>` : ''}${modsHtml(i)}<span class="pc-s">${tag(i)}</span></span></div>`).join('')}</div>`).join('')}</div>${note}</div>`;
  }

  function routeOf(c) {
    if (c.no_prep) return null;
    if (c.station_id) return c.station_id;
    const cat = st.cfg.categories.find((k) => k.square_id === c.category_id);
    return cat && !cat.no_prep ? cat.station_id : null;
  }
  K.routeOf = routeOf;

  // ------------------------------------------------------------------ actions
  const findItem = (id) => st.items.find((i) => i.id === id);
  // ------------------------------------------------------------------ refund alerts
  // Items refunded in Square in the last 30 minutes that this screen deals with, until someone taps OK here.
  const refundKey = (ctx) => 'kds.refack.' + ctx.key;
  function refundAlerts(ctx, kind, station) {
    const cut = Date.now() - 30 * 60e3;
    let seen = []; try { seen = JSON.parse(localStorage.getItem(refundKey(ctx)) || '[]'); } catch (_) {}
    const out = [];
    for (const it of st.items) {
      if (!it.refunded || !it.refunded_at || new Date(it.refunded_at) < cut) continue;
      const o = st.orders.find((x) => x.id === it.order_id); if (!o) continue;
      if (o.completed_at && new Date(o.completed_at) < new Date(it.refunded_at)) continue;   // already collected before the refund
      const mine = kind === 'station' ? station && it.station_id === station.id
        : kind === 'window' ? !it.skip_window && !it.hand_over && (it.station_id || it.no_prep) : !it.hand_over;
      if (!mine) continue;
      const sig = it.id + ':' + it.refunded;
      out.push({ it, o, sig, seen: seen.includes(sig) });
    }
    return out;
  }
  function refundAck(ctx, all) {
    const list = refundAlerts(ctx, ctx.kind, ctx.station);
    try { localStorage.setItem(refundKey(ctx), JSON.stringify(list.map((a) => a.sig).slice(-200))); } catch (_) {}
  }
  function refundHtml(ctx, kind, station) {
    const list = refundAlerts(ctx, kind, station).filter((a) => !a.seen);
    if (!list.length) { ctx.refundSeen = new Set(); return ''; }
    const fresh = list.some((a) => !(ctx.refundSeen || new Set()).has(a.sig));
    ctx.refundSeen = new Set(list.map((a) => a.sig));
    if (fresh && ctx.p && ctx.p.sound !== false) K.beep('late', ctx.p.vol);
    return `<div class="banner refund-banner"><span class="rf-h">↩ REFUNDED — don't make / don't hand over:</span>
      ${list.map((a) => `<span class="rf-it"><b>${a.it.refunded}× ${esc(a.it.item_name)}${a.it.variation_name ? ' · ' + esc(a.it.variation_name) : ''}</b> ${esc(ono(a.o))}${a.o.refunded ? ' (whole order)' : ''}</span>`).join('')}
      <button class="btn rf-ok" data-refack>OK, seen</button></div>`;
  }
  // event station that hands over to customers: what's cooked and waiting on the shelf, per order + totals per item
  function shelfItems(o, stationId) {
    return (st.itemsByOrder.get(o.id) || []).filter((i) => !i.removed && i.hand_over && i.station_id === stationId && i.qty_window > i.qty_front);
  }
  function shelfHtml(station) {
    const rows = [], tot = new Map();
    for (const o of st.orders) {
      if (o.status === 'cancelled' || o.status === 'completed') continue;
      const its = shelfItems(o, station.id); if (!its.length) continue;
      const since = its.map((i) => i.prepared_at || i.window_at).filter(Boolean).sort()[0] || o.updated_at;
      its.forEach((i) => { const k = i.item_name + (i.variation_name ? ' · ' + i.variation_name : ''); tot.set(k, (tot.get(k) || 0) + i.qty_window - i.qty_front); });
      rows.push({ o, its, since });
    }
    const n = [...tot.values()].reduce((a, b) => a + b, 0);
    rows.sort((a, b) => new Date(a.since) - new Date(b.since));
    return `<div class="shelf"><div class="shelf-h"><b>🍽 Cooked — waiting for pickup: ${n}</b>${n ? ' · ' + [...tot].sort((a, b) => b[1] - a[1]).map(([k, q]) => `<span class="shelf-t">${q}× ${esc(k)}</span>`).join(' ') : ' <span class="muted">nothing waiting</span>'}</div>
      ${rows.length ? `<div class="shelf-row">${rows.map((r) => `<button class="shelf-o" data-act="shelf" data-order="${r.o.id}" title="Tap when the customer has collected it">
        <span class="shelf-no">${onoHtml(r.o)}${timerHtml(r.since, { warn: 5 * 60e3, late: 10 * 60e3 })}</span>
        <span class="shelf-its">${r.its.map((i) => `${i.qty_window - i.qty_front}× ${esc(i.item_name)}${i.variation_name ? ' · ' + esc(i.variation_name) : ''}`).join('<br>')}</span>
        <span class="shelf-go">Handed over ✓</span></button>`).join('')}</div>` : ''}</div>`;
  }
  const findOrder = (id) => st.orders.find((o) => o.id === id);
  const stationFilter = (ctx) => (ctx.kind === 'station' ? ctx.station.id : null);

  async function undoItem(ctx, itemId, stage, since) {
    const evs = await api.recentEvents(stage, stationFilter(ctx), 15);
    const mine = evs.filter((x) => x.order_item_id === itemId && (!since || new Date(x.at) >= since - 3000));
    if (!mine.length) throw new Error('Nothing to undo');
    for (const e of since ? mine : mine.slice(0, 1)) await api.recall(e.id, ctx.key);
  }
  // ---- Undo button: the last pushes made on THIS screen, newest first (kept 2 minutes)
  const UNDO_MS = 120e3;
  function rememberUndo(ctx, entry) {
    ctx.undo = (ctx.undo || []).filter((u) => Date.now() - u.at < UNDO_MS);
    ctx.undo.unshift(entry); ctx.undo = ctx.undo.slice(0, 10);
    paintUndo(ctx);
  }
  function paintUndo(ctx) {
    const b = K.$('#undo'); if (!b) return;
    ctx.undo = (ctx.undo || []).filter((u) => Date.now() - u.at < UNDO_MS);
    const u = ctx.undo[0];
    b.hidden = !u || K.offline;
    if (u) b.innerHTML = `↶ Undo <small>${esc(u.label)}</small>`;
  }
  async function doUndo(ctx) {
    const u = (ctx.undo || [])[0]; if (!u) return;
    const b = K.$('#undo'); if (b) b.disabled = true;
    try {
      if (u.orderId) await undoOrder(ctx, u.orderId, u.stage, u.at);
      else for (const id of u.items) await undoItem(ctx, id, u.stage, u.at);
      ctx.undo.shift(); K.toast(`Undone — ${u.label} is back on screen`);
    } catch (err) { K.toast(err.message === 'Nothing to undo' ? 'That push can no longer be undone here — use Recall' : err.message, { error: true }); ctx.undo.shift(); }
    if (b) b.disabled = false;
    paintUndo(ctx); K.reload(0);
  }
  async function undoOrder(ctx, orderId, stage, since) {
    const evs = (await api.recentEvents(stage, stationFilter(ctx), 5)).filter((x) => x.order_id === orderId && (!since || new Date(x.at) >= since - 3000));
    if (!evs.length) throw new Error('Nothing to undo');
    for (const e of evs) await api.recall(e.id, ctx.key);
  }

  async function onAction(e, ctx) {
    const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
    e.stopPropagation();
    const act = el.dataset.act;
    if (el.classList.contains('busy')) return;
    const sig = el.dataset.sig || [el.dataset.act, el.dataset.item, el.dataset.order, el.dataset.n].join('|');
    if (ctx.lastTap && Date.now() - ctx.lastTap.t < 350 && ctx.lastTap.sig !== sig) return;   // screen just changed under the finger
    ctx.lastTap = { t: Date.now(), sig };
    el.classList.add('busy'); setTimeout(() => el.classList.remove('busy'), 800);
    try {
      if (act === 'bump') {
        const it = findItem(el.dataset.item); const o = it && findOrder(it.order_id);
        const force = el.dataset.force === '1';
        const t0 = Date.now();
        const n = await api.bump(el.dataset.item, el.dataset.stage, el.dataset.n === 'all' ? null : +el.dataset.n, ctx.key, force);
        if (!n) K.toast('Nothing left to bump on that item');
        else if (it) rememberUndo(ctx, { at: t0, stage: el.dataset.stage, items: [it.id], label: `${n}× ${it.item_name} · ${ono(o || {})}` });
      } else if (act === 'batch') {
        const parts = el.dataset.items.split('|').map((x) => x.split(':'));
        let n = 0;
        const t0 = Date.now();
        for (const [id, q] of parts) n += await api.bump(id, 'window', +q, ctx.key, el.dataset.force === '1');
        const it = findItem(parts[0][0]);
        if (n && it) rememberUndo(ctx, { at: t0, stage: 'window', items: parts.map((x) => x[0]), label: `${n}× ${it.item_name}` });

      } else if (act === 'shelf') {
        const o = findOrder(el.dataset.order); let n = 0; const t0 = Date.now();
        for (const it of shelfItems(o, ctx.station.id)) n += await api.bump(it.id, 'front', it.qty_window - it.qty_front, ctx.key, false);
        if (n) rememberUndo(ctx, { at: t0, stage: 'front', orderId: o.id, label: `${ono(o)} — handed over` });
      } else if (act === 'handover') {
        const o = findOrder(el.dataset.order);
        const allReady = allWindowDone(o); let n = 0; const t0 = Date.now();
        for (const it of liveItems(o)) {
          const q = it.qty_window - it.qty_front;
          if (q > 0 && (allReady || !K.isHeld(it))) n += await api.bump(it.id, 'front', q, ctx.key, false);
        }
        if (n) rememberUndo(ctx, { at: t0, stage: 'front', orderId: o.id, label: `${ono(o)} — handed over` });

      } else if (act === 'order') {
        const o = findOrder(el.dataset.order); const t0 = Date.now();
        const n = await api.bumpOrder(el.dataset.order, el.dataset.stage, stationFilter(ctx), ctx.key, false);
        if (n) rememberUndo(ctx, { at: t0, stage: el.dataset.stage, orderId: o.id, label: `${ono(o)} — ${{ prep: 'done', window: 'finished', front: 'picked up' }[el.dataset.stage]}` });
        const verb = { prep: 'done', window: 'finished', front: 'collected' }[el.dataset.stage];

      } else if (act === 'force') {
        const o = findOrder(el.dataset.order);
        const stage = el.dataset.stage;
        const ok = await K.confirm(stage === 'front' ? `Complete ${ono(o)} now?` : `Finish all of ${ono(o)}?`,
          stage === 'front' ? 'Marks every item as made, finished and collected — use when the customer has taken the order or it was handed over outside the system.'
            : 'Marks every item as made and finished, even if a station hasn\'t bumped it. Shown as "forced" in reports.', 'Yes, complete');
        if (!ok) return;
        await api.bumpOrder(o.id, stage, null, ctx.key, true);

      } else if (act === 'dismiss') {
        dismiss(el.dataset.order); drawBoard(ctx); return;
      }
      K.reload(0);
    } catch (err) { K.toast(err.message, { error: true }); K.reload(0); }
  }

  // ------------------------------------------------------------------ drawers
  function settingsDrawer(ctx) {
    const p = ctx.p;
    const seg = (name, opts) => `<div class="seg" data-pref="${name}">${opts.map(([v, l]) => `<button data-v="${v}" class="${String(p[name]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    K.drawer('Display settings', `
      <div class="field"><label>Layout</label>${seg('layout', LAYOUTS[ctx.kind])}</div>
      <div class="field"><label>Text size</label>${seg('fs', [['0.9', 'A−'], ['1', 'A'], ['1.15', 'A+'], ['1.3', 'A++']])}</div>
      <div class="field"><label>Theme</label>${seg('theme', [['dark', 'Dark'], ['light', 'Light']])}</div>
      <div class="field"><label>Chime when items drop in</label>${seg('sound', [['true', 'On'], ['false', 'Off']])}</div>
      <details class="more-settings"><summary>More settings ▸</summary>
      <div class="field"><label>Card size</label>${seg('size', [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']])}</div>
      <div class="field"><label>Order sorting</label>${seg('sort', [['oldest', 'Oldest first'], ['newest', 'Newest first'], ['online', 'Online first'], ...(ctx.kind === 'window' ? [['ready', 'Ready first']] : [])])}</div>
      <div class="field"><label>New order alert (flashing banner)</label><div class="row">${seg('alert', [['tap', 'Until tapped'], ['15', '15 seconds'], ['off', 'Off']])}<button class="btn sm" id="alert-test">Test</button></div></div>
      <div class="field"><label>Chime volume</label><div class="row">${seg('vol', [['low', 'Low'], ['med', 'Medium'], ['high', 'Loud']])}<button class="btn sm" id="snd-test">🔔 Test</button></div></div>
      ${ctx.kind !== 'front' ? `<div class="field"><label>All-day count sidebar</label>${seg('sidebar', [['true', 'Show'], ['false', 'Hide']])}</div>` : ''}
      ${ctx.kind === 'window' ? `<div class="field"><label>Make line rows</label>${seg('batch', [['false', 'One row per item'], ['true', 'Group identical (same pack + modifiers)']])}</div>` : ''}
      ${ctx.kind === 'window' ? `<div class="field"><label>"Still in the kitchen" strip (orders not ready yet)</label>${seg('coming', [['true', 'Show'], ['false', 'Hide']])}</div>` : ''}
      ${ctx.kind === 'station' ? `<div class="field"><label>"Items at other stations" hint</label>${seg('others', [['true', 'Show'], ['false', 'Hide']])}</div>
      <div class="field"><label>Items already bumped</label>${seg('hideDone', [['false', 'Show faded'], ['true', 'Hide']])}</div>` : ''}
      </details>
      <p class="muted" style="font-size:.85em">Settings are saved on this screen/device only.</p>`, (w) => {
      w.querySelector('.body').onclick = (e) => {
        if (e.target.closest('#alert-test')) {
          const m0 = (ctx.kind === 'station' ? stationModel(ctx.station.id, p) : ctx.kind === 'window' ? windowModel(p) : frontModel(p))[0];
          w.remove();
          if (m0) newOrderAlert({ ...ctx, p: { ...p, alert: p.alert === 'off' ? '15' : p.alert } }, m0.items.slice(0, 3).map((i) => ({ id: i.id, n: i.qty })));
          else K.toast('No orders on screen to show a test with');
          return;
        }
        if (e.target.closest('#snd-test')) { K.unlockAudio(); setTimeout(() => K.beep('new', p.vol), 60); return; }
        if (e.target.closest('#dlock-on')) { K.lock.set(ctx.kind === 'station' ? 'station' : ctx.kind, ctx.station?.id, K.$('.topbar .title').textContent.trim()); w.remove(); K.toast('This device is now locked to this screen'); return; }
        if (e.target.closest('#dlock-off')) { w.remove(); K.unlockDevice(); return; }
        const b = e.target.closest('[data-v]'); if (!b) return;
        const name = b.parentElement.dataset.pref; let v = b.dataset.v;
        if (v === 'true' || v === 'false') v = v === 'true';
        p[name] = v; K.savePrefs(ctx.key, p);
        b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        K.applyTheme(p); drawBoard(ctx);
        if (name === 'vol') { K.unlockAudio(); setTimeout(() => K.beep('new', v), 60); }
      };
    });
  }

  // simple picture guide for staff, per screen
  function helpDrawer(ctx) {
    const k = ctx.kind, row = (icon, t, d) => `<div class="help-row"><div class="help-ic">${icon}</div><div><b>${t}</b><div class="muted">${d}</div></div></div>`;
    const how = {
      station: [
        row('👆', 'Tap an item', 'Marks the whole item as done (all of them).'),
        row('<span class="qty multi qtap" style="font-size:.8em"><span>2</span><em>−1</em></span>', 'Tap the orange number', 'Marks just ONE as done — for when you send part of it.'),
        row('✅', 'DONE button', 'Marks everything on that order for your station as done.'),
        row('↶', 'Undo (top bar)', 'Pushed the wrong one? Tap Undo straight away — it puts it back.'),
      ],
      window: [
        row('👆', 'Tap a ready item', 'Finishes all of it for that order.'),
        row('<span class="qty multi qtap" style="font-size:.8em"><span>2</span><em>−1</em></span>', 'Tap the orange number / Finish 1', 'Finishes just ONE, oldest order first.'),
        row('🍳', '"Still in the kitchen"', 'Faded cards at the top are still being made — nothing to do yet.'),
        row('↶', 'Undo (top bar)', 'Finished the wrong one? Tap Undo straight away.'),
      ],
      front: [
        row('✅', 'Now serving tab', 'Orders ready to hand over. Green = all ready, orange = part ready.'),
        row('👆', 'Tap an item / COLLECTED', 'Hands over that item / the whole order.'),
        row('🔴', 'Red “Not collected”', 'Call the number again — the customer hasn’t picked it up.'),
        row('↶', 'Undo (top bar)', 'Marked the wrong order? Tap Undo straight away.'),
      ],
    }[k] || [];
    K.drawer('How to use this screen', `<div class="help">${how.join('')}
      <div class="help-colours"><b>Timer colours</b><span class="pill" style="background:var(--ok);color:#06210f">on time</span><span class="pill" style="background:var(--warn);color:#1f1300">getting late</span><span class="pill" style="background:var(--late);color:#fff">late</span></div>
      <p class="muted" style="font-size:.85em;margin-bottom:0">Open this again any time with the <b>?</b> button at the top.</p></div>`);
  }

  async function recallDrawer(ctx) {
    const d = K.drawer('Recall a bumped item', '<div class="muted">Loading…</div>');
    try {
      const evs = await api.recentEvents(ctx.stage, stationFilter(ctx), 120);
      const body = d.querySelector('.body');
      body.innerHTML = evs.length ? `<p class="muted" style="margin-top:0">Tap Recall to put it back on screen (last 2 hours).</p>` + evs.map((e) => `
        <div class="evt"><div class="grow"><div>${esc(ono({ order_no: e.order_no }))} · ${e.qty} × ${esc(e.item_name || '')}</div>
        <div class="muted" style="font-size:.85em">${K.time(e.at)}${e.forced ? ' · forced' : ''}</div></div>
        <button class="btn sm" data-ev="${e.id}">Recall</button></div>`).join('') : '<div class="empty" style="padding:30px">Nothing bumped recently</div>';
      body.onclick = async (e) => {
        const b = e.target.closest('[data-ev]'); if (!b) return;
        b.disabled = true;
        try { await api.recall(+b.dataset.ev, ctx.key); b.closest('.evt').remove(); K.toast('Recalled — back on screen'); K.reload(0); }
        catch (err) { K.toast(err.message, { error: true }); b.disabled = false; }
      };
    } catch (err) { d.querySelector('.body').textContent = err.message; }
  }

  let started = false;
  const ss = (k, v) => { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch (_) { return null; } };
  function startOverlay(ctx) {
    if (started) return;
    if (ss('kds-started')) {                       // already started in this tab (e.g. auto-update reload)
      started = true; K.keepAwake();
      const bar = document.createElement('div'); bar.className = 'livebar soundbar';
      bar.innerHTML = '<span>🔔 Screen updated — tap anywhere to turn the chime back on</span>';
      document.body.appendChild(bar);
      const wake = () => {
        K.unlockAudio(); K.keepAwake(); bar.remove();
        if (ss('kds-fs') === '1' && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      };
      document.addEventListener('pointerdown', wake, { once: true, capture: true });
      return;
    }
    const o = document.createElement('div'); o.className = 'start';
    const staff = api.mode === 'live' ? api.role !== 'admin' : true;
    o.innerHTML = `<h2>${esc(K.$('.topbar .title').textContent)}</h2><div class="muted">Tap to start this screen (turns on the new-order chime and keeps the screen awake)</div>
      <div class="row"><button class="btn primary" data-go="1">▶ Start screen</button><button class="btn" data-go="fs">Start full screen</button></div>
`;
    o.onclick = (e) => {
      const g = e.target.closest('[data-go]'); if (!g) return;
      started = true; K.unlockAudio(); K.keepAwake(); ss('kds-started', '1');
      const lm = o.querySelector('#lockme'); if (lm && lm.checked && ctx) K.lock.set(ctx.kind === 'station' ? 'station' : ctx.kind, ctx.station?.id, K.$('.topbar .title').textContent.trim());
      if (g.dataset.go === 'fs') { ss('kds-fs', '1'); document.documentElement.requestFullscreen?.().catch(() => {}); }
      o.remove();
    };
    document.body.appendChild(o);
  }

  // ------------------------------------------------------------------ routes
  K.routes.station = (r) => screen(r, 'station');
  K.routes.window = (r) => screen(r, 'window');
  K.routes.front = (r) => screen(r, 'front');
  const onData = () => { if (K.screenCtx && K.$('#wrap')) drawBoard(K.screenCtx); };
  K.routes.station.onData = K.routes.window.onData = K.routes.front.onData = onData;
  K.routes.station.live = K.routes.window.live = K.routes.front.live = true;

  // customer-facing pickup board (no buttons)
  K.routes.board = function () {
    K.applyTheme(K.prefs('board', { theme: 'dark' }));
    document.getElementById('app').innerHTML = `<div class="pboard two"><section class="prep"><h2>Preparing</h2><div class="nums" id="pb-prep"></div></section>
      <section class="serving"><h2>Now serving</h2><div class="nums" id="pb-ready"></div>
      <div class="pb-key"><span class="k part"></span>Part of your order is ready <span class="k all"></span>Whole order ready</div></section></div>
      ${window.qrcode ? `<div class="pb-qr"><div class="pb-qr-code">${(() => { const qr = qrcode(0, 'M'); qr.addData(location.origin + '/track'); qr.make(); return qr.createSvgTag({ cellSize: 6, margin: 1, scalable: true }); })()}</div><div><b>Get a buzz when it's ready</b><span>Scan · type your order number or name · tap Turn on alerts</span></div></div>` : ''}
      <a href="#/" class="iconbtn" style="position:fixed;left:8px;bottom:8px;opacity:.25">←</a>`;
    K.$('.pboard').onclick = () => { K.unlockAudio(); K.keepAwake(); document.documentElement.requestFullscreen?.().catch(() => {}); };
    K.routes.board.onData();
  };
  let boardSeen = null;
  // shrink the numbers until every order fits on the TV; if there are still too many, show "+N more"
  function fitNums(el) {
    if (!el) return;
    const fits = () => el.scrollHeight <= el.clientHeight + 1;
    let f = 9; el.style.setProperty('--nf', f + 'vh');
    while (!fits() && f > 3.6) { f -= 0.4; el.style.setProperty('--nf', f.toFixed(1) + 'vh'); }
    if (fits()) return;
    const kids = [...el.children]; let hidden = 0;
    const more = document.createElement('div'); more.className = 'num more'; el.appendChild(more);
    while (!fits() && kids.length) { kids.pop().remove(); hidden++; more.textContent = '+' + hidden + ' more'; }
  }
  window.addEventListener('resize', () => { if (K.$('#pb-prep')) K.routes.board.onData(); });
  K.routes.board.live = true;
  K.routes.board.onData = function () { try { boardData(); } catch (e) { console.error('board render error', e); } };
  function boardData() {
    const prep = K.$('#pb-prep'), ready = K.$('#pb-ready'); if (!prep) return;
    const live = st.orders.filter((o) => ['new', 'preparing', 'at_window', 'ready'].includes(o.status)).sort((a, b) => new Date(a.received_at) - new Date(b.received_at));
    const pk = new Map(live.map((o) => [o.id, K.pickup(o)]));
    const serving = live.filter((o) => o.status === 'ready' || pk.get(o.id).collectable);
    const num = (o) => {
      if (byName(o)) { const w = String(o.customer_name).trim().split(/\s+/); return `<span class="pb-name">${esc(w[0] + (w[1] ? ' ' + w[1][0].toUpperCase() + '.' : ''))}</span>`; }
      return esc(String(o.order_no ?? o.kds_seq));
    };
    prep.innerHTML = live.filter((o) => !serving.includes(o)).map((o) => `<div class="num">${num(o)}</div>`).join('');
    ready.innerHTML = serving.map((o) => {
      const k = pk.get(o.id);
      const uc = uncollected(o);
      if (o.status === 'ready') return `<div class="num all ${uc ? 'uc' : Date.now() - new Date(o.ready_at) < 60e3 ? 'fresh' : ''}">${num(o)}${uc ? '<small>Please collect</small>' : ''}</div>`;
      return `<div class="num part ${uc ? 'uc' : ''}">${num(o)}<small>${uc ? 'Please collect · ' : ''}${k.readyOrDone} of ${k.total} ready</small></div>`;
    }).join('');
    fitNums(prep); fitNums(ready);
    const ids = new Set(serving.map((o) => o.id + ':' + pk.get(o.id).readyOrDone));
    if (boardSeen && [...ids].some((id) => !boardSeen.has(id))) K.beep('new');
    boardSeen = ids;
  };
})();
