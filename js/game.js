(() => {
	'use strict';

	/* =========================================================
	   Константы. Все размеры — в «логических» пикселях сцены,
	   а не в пикселях экрана: масштабирование делает CSS-transform.
	   ========================================================= */
	const LAYOUTS = {
		landscape: { width: 1920, height: 900 },   // таблица справа от поля
		portrait:  { width: 1600, height: 1250 },  // таблица под полем (узкое окно)
	};
	const FIELD = { width: 1600, height: 810 };

	const LIMITS = { maxAmmo: 30, maxTargets: 5 };

	// Положение пистолета и точки прицеливания относительно курсора
	const GUN = { width: 400, height: 550, minTop: 280, topOffset: 280, aimX: 176, aimY: -150, spread: 4 };

	// Мишень 50×165: голова, корпус, ноги + кольца с центром (25, 45)
	const TARGET = { width: 50, height: 165, ringCenter: { x: 25, y: 45 } };
	const RINGS = [            // от центра наружу: радиус → очки
		{ r: 5,  score: 10 },
		{ r: 10, score: 9 },
		{ r: 15, score: 8 },
		{ r: 20, score: 7 },
		{ r: 25, score: 6 },
	];
	const SILHOUETTE = {
		head: { x1: 15, x2: 35, y1: 0,   y2: 20 },
		body: { x1: 0,  x2: 50, y1: 20,  y2: 110 },
		legs: { y1: 110, y2: 166, halfTop: 25, halfBottom: 10 },   // трапеция
	};

	// Тени под мишенями: [номер картинки shadowN.png, left] для каждой мишени (null — без тени)
	const SHADOWS = {
		1: [null],
		2: [[2, 712], [4, 840]],
		3: [[2, 670], null, [4, 885]],
		4: [[1, 637], [2, 740], [4, 813], [5, 915]],
		5: [[1, 620.333], [2, 705.666], null, [4, 846.666], [5, 930.5]],
	};

	const GUN_FRAMES = 5;          // pistolet00..04.svg
	const FRAME_MS = 30;           // чем меньше, тем быстрее возврат оружия

	const SOUND_FILES = {
		shot:     'sound/vistrel_bez_gilzy.mp3',
		shell:    'sound/gilza.mp3',
		bolt:     'sound/zatvor.mp3',
		dry:      'sound/osechka.mp3',
		ricochet: 'sound/zvukRikosheta.mp3',
	};

	/* =========================================================
	   Элементы
	   ========================================================= */
	const $ = (id) => document.getElementById(id);
	const el = {
		menuLayer: $('menuLayer'), menu: $('menu'),
		inputAmmo: $('inputAmmo'), inputTargets: $('inputTargets'),
		gameLayer: $('gameLayer'), stage: $('stage'),
		field: $('field'), targets: $('targets'), pistol: $('pistol'),
		ammo: $('ammo'), scoreboard: $('scoreboard'), scoreRow: $('scoreRow'),
		shots: $('shotsValue'), time: $('timeValue'), score: $('scoreValue'),
		replay: $('replay'),
	};

	/* =========================================================
	   Масштабирование под окно
	   ========================================================= */
	let scale = 1;
	let layout = 'landscape';

	function fit() {
		const vw = window.innerWidth;
		const vh = window.innerHeight;

		// Выбираем раскладку, в которой сцена получается крупнее
		const sLandscape = Math.min(vw / LAYOUTS.landscape.width, vh / LAYOUTS.landscape.height);
		const sPortrait  = Math.min(vw / LAYOUTS.portrait.width,  vh / LAYOUTS.portrait.height);
		layout = sPortrait > sLandscape ? 'portrait' : 'landscape';
		scale = Math.max(layout === 'portrait' ? sPortrait : sLandscape, 0.05);

		const { width, height } = LAYOUTS[layout];
		el.stage.dataset.layout = layout;
		el.stage.style.width = width + 'px';
		el.stage.style.height = height + 'px';
		el.stage.style.left = (vw - width * scale) / 2 + 'px';
		el.stage.style.top = (vh - height * scale) / 2 + 'px';
		el.stage.style.transform = `scale(${scale})`;

		const root = document.documentElement.style;
		root.setProperty('--scale', scale);
		root.setProperty('--hole', Math.max(3, 2.2 / scale) + 'px');      // пробоина не меньше ~2px на экране
		root.setProperty('--menu-scale', Math.min(1.25, (vw * 0.94) / 854, (vh * 0.94) / 404));
	}

	window.addEventListener('resize', fit);
	window.addEventListener('orientationchange', fit);
	if (window.visualViewport) window.visualViewport.addEventListener('resize', fit);

	/* =========================================================
	   Звук и картинки
	   ========================================================= */
	const sounds = {};
	for (const [name, src] of Object.entries(SOUND_FILES)) {
		const a = new Audio(src);
		a.preload = 'auto';
		sounds[name] = a;
	}

	function play(name) {
		const a = sounds[name].cloneNode();      // клон, чтобы выстрелы могли звучать внахлёст
		const p = a.play();
		if (p && p.catch) p.catch(() => {});
	}

	const gunImages = [];
	for (let i = 0; i < GUN_FRAMES; i++) gunImages.push(`img/pistolet0${i}.svg`);
	const EMPTY_GUN = 'img/osechka.svg';
	[...gunImages, EMPTY_GUN, 'img/shadow1.png', 'img/shadow2.png', 'img/shadow4.png', 'img/shadow5.png']
		.forEach((src) => { const img = new Image(); img.src = src; if (img.decode) img.decode().catch(() => {}); });

	/* =========================================================
	   Состояние игры
	   ========================================================= */
	const state = {
		phase: 'menu',        // menu | playing | finished
		ammo: 0,
		shots: 0,
		downed: 0,            // сколько мишеней сбито (попадание в «десятку»)
		targets: [],          // { el, x, y, down, row, digits, count }
		shadows: [],
		startedAt: 0,
		elapsed: 0,
		raf: 0,
	};
	const gun = { x: 0, y: 0 };
	let gunAnimToken = 0;

	/* =========================================================
	   Построение мишеней и таблицы
	   ========================================================= */
	function buildTargetElement() {
		const m = document.createElement('div');
		m.className = 'mishen';

		for (let d = 9; d >= 6; d--) {
			const p = document.createElement('p');
			p.className = `digit digit${d}`;
			p.textContent = d;
			m.appendChild(p);
		}
		for (let r = 6; r <= 10; r++) {
			const ring = document.createElement('div');
			ring.className = `ring ring${r}`;
			m.appendChild(ring);
		}
		const figure = document.createElement('div');
		figure.className = 'figure';
		m.appendChild(figure);
		return m;
	}

	function buildRow(index) {
		const row = document.createElement('div');
		row.className = 'row row-cel';
		row.innerHTML = `<span class="label">cel ${index}:</span><span class="digits" data-size="md"></span>`;
		el.scoreboard.insertBefore(row, el.scoreRow);
		return { row, digits: row.querySelector('.digits') };
	}

	function buildScene(targetCount) {
		clearScene();

		for (let i = 0; i < targetCount; i++) {
			const m = buildTargetElement();
			el.targets.appendChild(m);
			const { row, digits } = buildRow(i + 1);
			state.targets.push({ el: m, x: 0, y: 0, down: false, row, digits, count: 0, shadow: null });
		}

		// Позиции мишеней в координатах поля берём из вёрстки (offset* не зависят от масштаба)
		for (const t of state.targets) {
			t.x = el.targets.offsetLeft + t.el.offsetLeft;
			t.y = el.targets.offsetTop + t.el.offsetTop;
		}

		// Тени
		(SHADOWS[targetCount] || []).forEach((cfg, i) => {
			if (!cfg) return;
			const img = document.createElement('img');
			img.className = 'shadow';
			img.src = `img/shadow${cfg[0]}.png`;
			img.alt = '';
			img.draggable = false;
			img.style.left = cfg[1] + 'px';
			el.field.insertBefore(img, el.pistol);
			state.targets[i].shadow = img;
			state.shadows.push(img);
		});
	}

	function clearScene() {
		el.targets.textContent = '';
		state.shadows.forEach((s) => s.remove());
		state.shadows = [];
		el.scoreboard.querySelectorAll('.row-cel').forEach((r) => r.remove());
		state.targets = [];
	}

	/* =========================================================
	   Геометрия попаданий (в локальных координатах мишени)
	   ========================================================= */
	function classifyHit(lx, ly) {
		const c = TARGET.ringCenter;
		const dist = Math.hypot(lx - c.x, ly - c.y);
		for (const ring of RINGS) {
			if (dist <= ring.r) return { kind: 'ring', score: ring.score };
		}

		const { head, body, legs } = SILHOUETTE;
		if (lx >= head.x1 && lx <= head.x2 && ly >= head.y1 && ly < head.y2) return { kind: 'body' };
		if (lx >= body.x1 && lx <= body.x2 && ly >= body.y1 && ly < body.y2) return { kind: 'body' };
		if (ly >= legs.y1 && ly <= legs.y2) {
			const k = (ly - legs.y1) / (legs.y2 - legs.y1);
			const half = legs.halfTop + (legs.halfBottom - legs.halfTop) * k;
			if (Math.abs(lx - TARGET.width / 2) <= half) return { kind: 'body' };
		}
		return null;
	}

	function findHit(ax, ay) {
		for (const t of state.targets) {
			if (t.down) continue;
			const lx = ax - t.x;
			const ly = ay - t.y;
			if (lx < 0 || lx > TARGET.width || ly < 0 || ly > TARGET.height + 1) continue;
			const hit = classifyHit(lx, ly);
			if (hit) return { target: t, lx, ly, ...hit };
		}
		return null;
	}

	/* =========================================================
	   Пистолет
	   ========================================================= */
	function toField(e) {
		const r = el.field.getBoundingClientRect();
		const k = r.width / FIELD.width;
		return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
	}

	function moveGun(p) {
		gun.x = p.x - GUN.width / 2;
		gun.y = Math.max(p.y - GUN.topOffset, GUN.minTop);   // пистолет не поднимается выше мишеней
		el.pistol.style.transform = `translate(${gun.x}px, ${gun.y}px)`;
	}

	function animateShot() {
		const token = ++gunAnimToken;
		let frame = 0;
		const step = () => {
			if (token !== gunAnimToken) return;
			if (frame >= GUN_FRAMES) {
				el.pistol.src = state.ammo > 0 ? gunImages[0] : EMPTY_GUN;
				return;
			}
			el.pistol.src = gunImages[frame++];
			setTimeout(step, FRAME_MS);
		};
		step();
	}

	/* =========================================================
	   Выстрел
	   ========================================================= */
	const jitter = () => Math.floor(Math.random() * (GUN.spread * 2 + 1)) - GUN.spread;   // искусственный разброс

	function fire() {
		if (state.phase === 'menu') return;

		// Патроны кончились — сухой щелчок. Игра уже закончена по другой причине — выстрелы игнорируем.
		if (state.ammo <= 0) {
			play('dry');
			return;
		}
		if (state.phase !== 'playing') return;

		state.ammo--;
		state.shots++;
		el.ammo.style.setProperty('--ammo', state.ammo);
		el.shots.textContent = state.shots;

		play('shot');
		if (Math.random() < 1 / 6) play('shell');
		animateShot();

		const ax = gun.x + GUN.aimX + jitter();
		const ay = gun.y + GUN.aimY + jitter();
		const hit = findHit(ax, ay);

		if (hit && hit.kind === 'ring') {
			addHole(hit.target, hit.lx, hit.ly);
			addScoreDigit(hit.target, hit.score);
			if (hit.score === 10) knockDown(hit.target);
		} else if (hit) {
			addHole(hit.target, hit.lx, hit.ly);          // попал в силуэт, но не в кольцо — тоже дырка
			addRicochet(hit.target, hit.lx, hit.ly);
		} else {
			addDust(ax, ay);                              // мимо мишени — пылевое облачко
		}

		if (state.ammo === 0 || state.downed === state.targets.length) finish();
		updateScore();
	}

	function addHole(t, lx, ly) {
		const h = document.createElement('div');
		h.className = 'hole';
		h.style.left = lx + 'px';
		h.style.top = ly + 'px';
		t.el.appendChild(h);
	}

	function addDust(x, y) {
		const dust = document.createElement('div');
		dust.className = 'dust';
		dust.style.left = x + 'px';
		dust.style.top = y + 'px';
		const rnd = (min, max) => min + Math.random() * (max - min);
		for (let i = 0; i < 4; i++) {
			const puff = document.createElement('div');
			puff.className = 'dust-puff';
			puff.style.setProperty('--size', rnd(22, 40) + 'px');
			puff.style.setProperty('--dx', rnd(-18, 18) + 'px');
			puff.style.setProperty('--dy', rnd(-24, -4) + 'px');
			puff.style.setProperty('--delay', rnd(0, 0.08) + 's');
			dust.appendChild(puff);
		}
		el.field.insertBefore(dust, el.pistol);
		setTimeout(() => dust.remove(), 1100);
	}

	function addRicochet(t, lx, ly) {
		const r = document.createElement('div');
		r.className = 'ricochet';
		r.style.left = lx + 'px';
		r.style.top = ly + 'px';
		r.addEventListener('animationend', () => r.remove());
		t.el.appendChild(r);
		if (Math.random() < 1 / 6) setTimeout(() => play('ricochet'), 50);
	}

	function addScoreDigit(t, score) {
		const s = document.createElement('span');
		s.textContent = score;
		t.digits.appendChild(s);
		t.count++;
		t.digits.dataset.size = t.count > 25 ? 'xs' : t.count > 12 ? 'sm' : 'md';
	}

	function knockDown(t) {
		t.down = true;
		t.el.classList.add('is-down');
		if (t.shadow) t.shadow.classList.add('is-down');
		state.downed++;
	}

	function currentElapsed() {
		return state.phase === 'playing' ? (performance.now() - state.startedAt) / 1000 : state.elapsed;
	}

	// Было: popadaniy / (sekundomer.innerHTML + usedAmmo) — строки склеивались ("0.93" + 3 = "0.933").
	// Теперь складываются именно числа: секунды + выстрелы.
	function updateScore() {
		const denom = currentElapsed() + state.shots;
		const score = denom > 0 ? (state.downed / denom) * 10 : 0;
		el.score.textContent = Math.round(score * 100) / 100;
	}

	/* =========================================================
	   Секундомер, старт, завершение, перезапуск
	   ========================================================= */
	function tick(now) {
		if (state.phase !== 'playing') return;
		el.time.textContent = ((now - state.startedAt) / 1000).toFixed(3);
		state.raf = requestAnimationFrame(tick);
	}

	function finish() {
		state.elapsed = (performance.now() - state.startedAt) / 1000;
		state.phase = 'finished';
		cancelAnimationFrame(state.raf);
		el.time.textContent = state.elapsed.toFixed(3);
		el.replay.textContent = 'play again';
		if (state.ammo <= 0) setTimeout(() => { if (state.phase === 'finished') el.pistol.src = EMPTY_GUN; }, GUN_FRAMES * FRAME_MS + 10);
	}

	function clampInput(input, max) {
		let n = parseInt(input.value.replace(/\D/g, ''), 10);
		if (!Number.isFinite(n) || n <= 0 || n > max) n = max;
		input.value = n;
		return n;
	}

	function startGame() {
		const ammo = clampInput(el.inputAmmo, LIMITS.maxAmmo);
		const targetCount = clampInput(el.inputTargets, LIMITS.maxTargets);

		el.gameLayer.classList.add('is-active');
		document.body.classList.add('is-playing');
		el.menuLayer.classList.add('is-hidden');
		fit();

		buildScene(targetCount);

		Object.assign(state, { phase: 'playing', ammo, shots: 0, downed: 0, elapsed: 0 });
		el.ammo.style.setProperty('--ammo', ammo);
		el.shots.textContent = '0';
		el.time.textContent = '0.000';
		el.score.textContent = '0';
		el.replay.textContent = 'restart game';
		el.pistol.src = gunImages[0];
		moveGun({ x: FIELD.width / 2, y: FIELD.height * 0.7 });

		play('bolt');
		state.startedAt = performance.now();
		state.raf = requestAnimationFrame(tick);
	}

	function backToMenu() {
		cancelAnimationFrame(state.raf);
		state.phase = 'menu';
		gunAnimToken++;
		clearScene();
		el.gameLayer.classList.remove('is-active');
		document.body.classList.remove('is-playing');
		el.menuLayer.classList.remove('is-hidden');
	}

	/* =========================================================
	   События
	   ========================================================= */
	el.menu.addEventListener('submit', (e) => { e.preventDefault(); startGame(); });

	[el.inputAmmo, el.inputTargets].forEach((input) => {
		input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, ''); });   // и при вставке тоже
		input.addEventListener('focus', () => input.select());
	});

	el.replay.addEventListener('click', backToMenu);

	el.field.addEventListener('contextmenu', (e) => e.preventDefault());
	el.field.addEventListener('pointermove', (e) => moveGun(toField(e)));
	el.field.addEventListener('pointerdown', (e) => {
		if (e.pointerType === 'mouse' && e.button > 2) return;
		moveGun(toField(e));       // на тач-экране курсора нет — наводимся в точку касания
		if (e.pointerType === 'touch') {
			setTouchUi(true);      // касание только двигает пистолет, стреляет кнопка FIRE
			return;
		}
		fire();
	});

	/* ---------- Сенсорное управление: кнопка FIRE ---------- */
	const fireBtn = $('fireBtn');

	function setTouchUi(on) { document.body.classList.toggle('is-touch', on || document.body.classList.contains('is-touch')); }
	setTouchUi(window.matchMedia('(pointer: coarse)').matches);

	fireBtn.addEventListener('pointerdown', (e) => {
		e.preventDefault();
		fire();
		if (navigator.vibrate) navigator.vibrate(12);
	});
	fireBtn.addEventListener('contextmenu', (e) => e.preventDefault());

	/* =========================================================
	   Полноэкранный режим: кнопка в углу и клавиша F; выход — Esc (его обрабатывает сам браузер)
	   ========================================================= */
	const fsBtn = $('fullscreenBtn');
	const root = document.documentElement;
	const canFullscreen = !!(root.requestFullscreen || root.webkitRequestFullscreen);
	const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;

	function toggleFullscreen() {
		let p;
		if (fsElement()) {
			p = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
		} else {
			p = (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
		}
		if (p && p.catch) p.catch(() => {});
	}

	function syncFullscreenUi() {
		fsBtn.classList.toggle('is-fullscreen', !!fsElement());
		fit();
	}

	if (canFullscreen) {
		fsBtn.addEventListener('click', () => { toggleFullscreen(); fsBtn.blur(); });
		document.addEventListener('fullscreenchange', syncFullscreenUi);
		document.addEventListener('webkitfullscreenchange', syncFullscreenUi);
		document.addEventListener('keydown', (e) => {
			if (e.key.toLowerCase() !== 'f' && e.code !== 'KeyF') return;
			if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
			if (e.target instanceof HTMLInputElement) return;     // не мешаем вводу в полях меню
			toggleFullscreen();
		});
	} else {
		fsBtn.hidden = true;   // например, iPhone Safari не поддерживает Fullscreen API
	}

	fit();
})();
