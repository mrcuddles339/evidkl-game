// =========================================================================
// 1. TELEGRAM MINI APP, SAFE AREA (DYNAMIC ISLAND) И ОПЛАТА STARS (XTR)
// =========================================================================
const tg = (window.Telegram && window.Telegram.WebApp) ? window.Telegram.WebApp : null;

const STAR_PRICES = {
  eu_import: 15,
  instant_repair: 20,
  coin_pack: 25,
  fast_build: 35,
  grid_revive: 50,
  anti_ice: 50,
  mobile_turbine: 60,
  air_dome: 75,
  sandbox_mode: 150,
  chief_dispatcher: 250
};

function applySafeAreaInsets() {
  let topInset = 0;
  let bottomInset = 0;
  if (tg) {
    const cTop = (tg.contentSafeAreaInset && Number(tg.contentSafeAreaInset.top)) || 0;
    const sTop = (tg.safeAreaInset && Number(tg.safeAreaInset.top)) || 0;
    const cBot = (tg.contentSafeAreaInset && Number(tg.contentSafeAreaInset.bottom)) || 0;
    const sBot = (tg.safeAreaInset && Number(tg.safeAreaInset.bottom)) || 0;
    // Используем только реальные отступы Telegram без искусственного чёрного зазора сверху
    topInset = Math.max(0, cTop + sTop);
    bottomInset = Math.max(0, Math.max(cBot, sBot));
    if (tg.viewportStableHeight && tg.viewportStableHeight > 200) {
      document.documentElement.style.setProperty('--tg-viewport-stable-height', `${Math.round(tg.viewportStableHeight)}px`);
    }
  }
  document.documentElement.style.setProperty('--safe-top', topInset > 0 ? `max(env(safe-area-inset-top, 0px), ${topInset}px)` : 'env(safe-area-inset-top, 0px)');
  document.documentElement.style.setProperty('--safe-bottom', bottomInset > 0 ? `max(env(safe-area-inset-bottom, 0px), ${bottomInset}px)` : 'env(safe-area-inset-bottom, 0px)');
  if (typeof resizeCanvas === 'function') {
    requestAnimationFrame(resizeCanvas);
  }
}

if (tg) {
  try {
    tg.ready();
    tg.expand();
    if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor('#090a0d');
    if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor('#030406');
    if (typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
    applySafeAreaInsets();
    tg.onEvent('safeAreaChanged', applySafeAreaInsets);
    tg.onEvent('contentSafeAreaChanged', applySafeAreaInsets);
    tg.onEvent('fullscreenChanged', applySafeAreaInsets);
    tg.onEvent('viewportChanged', applySafeAreaInsets);
  } catch (e) {}
}
applySafeAreaInsets();

function syncStaticStarPrices() {
  const euEl = document.getElementById('lensStarEuPrice');
  const heliEl = document.getElementById('lensStarHeliPrice');
  if (euEl) euEl.textContent = `⭐ ${STAR_PRICES.eu_import}`;
  if (heliEl) heliEl.textContent = `⭐ ${STAR_PRICES.instant_repair}`;
}

async function syncUserStateFromServer() {
  if (!tg || !tg.initData) return;
  try {
    const res = await fetch('/api/user-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: tg.initData })
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) return;

    const data = await res.json();
    if (!data || !Array.isArray(data.activeProducts)) return;

    const activeSet = new Set(data.activeProducts);
    sim.serverSynced = true;
    sim.serverEntitlements = activeSet;

    // Постоянные режимы: синхронизация активации и аннулирования при возврате Stars
    const hasSandbox = activeSet.has('sandbox_mode');
    sim.sandboxUnlocked = hasSandbox;
    if (hasSandbox) {
      localStorage.setItem('evidkl_sandbox', '1');
    } else {
      localStorage.removeItem('evidkl_sandbox');
      if (sim.sandboxActive) sim.sandboxActive = false;
    }

    const hasChief = activeSet.has('chief_dispatcher');
    sim.chiefDispatcher = hasChief;
    if (hasChief) {
      localStorage.setItem('evidkl_chief', '1');
    } else {
      localStorage.removeItem('evidkl_chief');
    }

    // Усиления на всю кампанию: активируем оплаченные и сбрасываем отозванные
    ['air_dome', 'anti_ice', 'mobile_turbine'].forEach(pid => {
      if (activeSet.has(pid)) {
        sim.upgrades[pid] = Math.max(sim.upgrades[pid] || 0, 1);
      } else if (sim.upgrades[pid]) {
        sim.upgrades[pid] = 0;
      }
    });

    if (sim.outline && sim.outline.length) {
      rebuildMapBuildings();
      syncReserveBtns();
      updateLiveHud();
      const diffChip = document.getElementById('diffChip');
      if (diffChip) {
        diffChip.textContent = sim.sandboxActive
          ? 'Пісочниця'
          : (sim.chiefDispatcher ? `${getDiff().name} ★` : getDiff().name);
      }
    }

    // Если открыто стартовое окно настроек или магазин — обновляем отображение
    const modalBg = document.getElementById('modalBg');
    if (modalBg && modalBg.classList.contains('open')) {
      const titleEl = document.querySelector('#modalBox .modal-title');
      if (titleEl && titleEl.textContent.includes('Налаштування зміни')) {
        openRegionModal();
      } else if (titleEl && titleEl.textContent.includes('Крамниця')) {
        openStarsShop();
      }
    }
  } catch (e) {
    // Автономний режим без бекенда — залишаємо локальний стан без помилок
  }
}

function haptic(type = 'medium') {
  try {
    if (!tg || !tg.HapticFeedback) return;
    if (type === 'error' || type === 'warning' || type === 'success') tg.HapticFeedback.notificationOccurred(type);
    else tg.HapticFeedback.impactOccurred(type);
  } catch (e) {}
}

let paymentBusy = false;

async function payWithStars(productId, onPaid) {
  if (paymentBusy) return;
  SFX.unlock();
  SFX.play('button_press');
  haptic('light');

  const price = STAR_PRICES[productId] || 0;

  // Автономний режим поза Telegram (або без openInvoice)
  if (!tg || !tg.initData || typeof tg.openInvoice !== 'function') {
    if (confirm(`Тестовий режим (поза Telegram).\nПідтвердити покупку «${productId}» за ⭐ ${price}?`)) {
      haptic('success');
      if (onPaid) onPaid();
    }
    return;
  }

  paymentBusy = true;
  const wasPaused = sim.paused;
  sim.paused = true;

  try {
    const res = await fetch('/api/create-stars-invoice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initData: tg.initData,
        productId
      })
    });

    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : {};
    if (!res.ok || !data.invoiceLink) {
      throw new Error(data.error || 'Сервер оплати Stars тимчасово недоступний');
    }

    tg.openInvoice(data.invoiceLink, (status) => {
      paymentBusy = false;
      if (status === 'paid') {
        haptic('success');
        if (onPaid) onPaid();
        setTimeout(() => syncUserStateFromServer(), 1200);
        if (!document.getElementById('modalBg').classList.contains('open')) {
          sim.paused = wasPaused;
        }
      } else {
        haptic(status === 'cancelled' ? 'warning' : 'error');
        if (!document.getElementById('modalBg').classList.contains('open')) {
          sim.paused = wasPaused;
        }
      }
    });
  } catch (err) {
    paymentBusy = false;
    haptic('error');
    if (!document.getElementById('modalBg').classList.contains('open')) {
      sim.paused = wasPaused;
    }
    setDistrictNote(`⚠️ Помилка оплати Stars: ${err.message}`, true);
  }
}

// =========================================================================
// 2. ЗАГРУЗКА ВСЕХ ТЕКСТУР ИЗ Light/assets/ (АВТОПОДБОР РАСШИРЕНИЙ И АЛИАСОВ)
// =========================================================================
const ASSET_NAMES = [
  'panel_bg', 'magnifier',
  'queue_button_on', 'queue_button_off',
  'critical_line_button_on_closed', 'critical_line_button_off_closed',
  'critical_line_button_on_open', 'critical_line_button_off_open',
  'crews_engines_nameplate', 'voltage_drop_nameplate', 'home_appliance_nameplate', 'district_name_nameplate',
  'weather_frost', 'weather_heat', 'weather_storm', 'weather_wind',
  'icing_nameplate_one', 'icing_nameplate_two',
  'ac_surge_nameplate_one', 'ac_surge_nameplate_two',
  'tree_fall_nameplate_one', 'tree_fall_nameplate_two',
  'lightning_nameplate_one', 'lightning_nameplate_two',
  'type_of_attack_cyber_attack', 'type_of_attack_sabotage',
  'time_speed_1x', 'time_speed_3x', 'time_speed_5x',
  'category_tpp', 'category_renewables', 'category_upgrades', 'category_protection',
  'tpp_in_category_tpp', 'electrical_subsation_in_category_tpp',
  'solar_panels_in_category_renewables', 'windmills_in_category_renewables',
  'map_solar_panel', 'map_windmill',
  'upgrade_turbin_tpp_ein_category_upgrades', 'filters_tpp_in_category_upgrades', 'automation_tpp_in_category_upgrades',
  'upgrade_solar_trackers_in_category', 'nanocoating_renewables_in_category_upgrades', 'increase_blades_renewables_in_category_upgrades',
  'battery_in_category_upgrades', 'cells_in_category_upgrades',
  'cyber_defense_in_category_protection', 'physical_perimeter_in_category_protection', 'private_air_defense_in_category_protection',
  'star_eu_import', 'star_instant_repair', 'star_fast_build', 'star_mobile_turbine',
  'star_air_dome', 'star_anti_ice', 'star_grid_revive',
  'star_coin_pack', 'star_sandbox_mode', 'star_chief_dispatcher'
];

// Фактические имена файлов в Light/assets/, отличающиеся от логических ключей
const ASSET_ALIASES = {
  physical_perimeter_in_category_protection: ['physical_perimeter__in_category_protection', 'physical_perimeter_in_category_protection'],
  star_coin_pack: ['star_shop', 'star_coin_pack']
};

const ASSET_EXTS = ['png', 'jpg', 'jpeg', 'webp'];
const ASSETS = {};
const ASSET_URLS = {};

function loadAssetAuto(name, onReady, onDone) {
  const baseCandidates = ASSET_ALIASES[name] || [name];
  const urls = [];
  baseCandidates.forEach(base => {
    ASSET_EXTS.forEach(ext => urls.push(`./assets/${base}.${ext}`));
  });
  let i = 0;
  let retriedFirst = false;
  const tryNext = () => {
    if (i >= urls.length) {
      if (onDone) onDone();
      return;
    }
    const url = urls[i];
    const img = new Image();
    img.onload = () => {
      ASSETS[name] = img;
      ASSET_URLS[name] = url;
      if (onReady) onReady(url, img);
      if (onDone) onDone();
    };
    img.onerror = () => {
      // Однократный повтор для основного .png при кратковременном сбросе соединения
      if (i === 0 && !retriedFirst) {
        retriedFirst = true;
        setTimeout(tryNext, 120);
        return;
      }
      i++;
      tryNext();
    };
    img.src = url;
  };
  tryNext();
}

let lastBannerArgs = null;

function initAllAssets() {
  const directDomMap = {
    voltage_drop_nameplate: 'btnVoltageImg',
    crews_engines_nameplate: 'btnCrewImg',
    time_speed_1x: 'spdImg1',
    time_speed_3x: 'spdImg3',
    time_speed_5x: 'spdImg5',
    category_tpp: 'catImgTpp',
    category_renewables: 'catImgRen',
    category_upgrades: 'catImgUpg',
    category_protection: 'catImgProt',
    star_coin_pack: 'catImgShop',
    star_eu_import: 'lensStarEuImg',
    star_instant_repair: 'lensStarHeliImg'
  };

  // Загружаем критичные UI-текстуры первыми, а тяжёлые карточки магазина — следом, с ограничением параллельности
  const priorityOrder = [...ASSET_NAMES].sort((a, b) => {
    const score = (n) => {
      if (n === 'panel_bg') return 0;
      if (n.startsWith('critical_line_button_') || n.startsWith('queue_button_') || n.startsWith('weather_') || n.startsWith('icing_') || n.startsWith('time_speed_') || n.startsWith('category_')) return 1;
      if (n === 'magnifier' || n === 'voltage_drop_nameplate' || n === 'crews_engines_nameplate') return 2;
      if (n.startsWith('star_')) return 4;
      return 3;
    };
    return score(a) - score(b);
  });

  const handleLoaded = (name, url) => {
    if (name === 'panel_bg') {
      const shell = document.getElementById('consoleShell');
      if (shell) shell.style.backgroundImage = `url('${url}')`;
    } else if (directDomMap[name]) {
      const el = document.getElementById(directDomMap[name]);
      if (el) el.src = url;
    } else if (name.startsWith('weather_')) {
      syncWeatherSprite();
    } else if (name.startsWith('critical_line_button_') || name.startsWith('queue_button_')) {
      renderBottomControls();
    }
    if (lastBannerArgs && (lastBannerArgs.p1 === name || lastBannerArgs.p2 === name) && sim.bannerTimer > 0) {
      applyBannerImages(lastBannerArgs.p1, lastBannerArgs.p2);
    }
  };

  let cursor = 0;
  const MAX_CONCURRENT = 6;
  const pump = () => {
    if (cursor >= priorityOrder.length) return;
    const name = priorityOrder[cursor++];
    loadAssetAuto(name, (url) => handleLoaded(name, url), pump);
  };
  for (let k = 0; k < Math.min(MAX_CONCURRENT, priorityOrder.length); k++) pump();
}

// =========================================================================
// 3. ЗВУКОВОЙ ДВИЖОК ДЛЯ TELEGRAM MINI APPS (iOS & ANDROID)
// =========================================================================
const SOUND_EXTS = ['mp3', 'wav', 'ogg'];
const SOUND_VOLUMES = {
  bgm: 0.09,
  alarm: 0.07,
  spark_overload: 0.06,
  transformer_breakdown: 0.14,
  switch_on: 0.26,
  switch_off: 0.25,
  button_press: 0.22,
  cover_flip: 0.24
};

const SOUND_COOLDOWNS_MS = {
  alarm: 4500,
  spark_overload: 3200,
  transformer_breakdown: 2500
};

const PITCH_VARIATION_SOUNDS = new Set(['switch_on', 'switch_off', 'cover_flip', 'button_press']);
const SINGLE_CHANNEL_SOUNDS = new Set(['alarm', 'spark_overload', 'transformer_breakdown']);
const SOUND_URLS = {};

const SFX = {
  bgmEl: null,
  audioCtx: null,
  enabled: true,
  unlocked: false,
  activeNodes: new Set(),
  channelNodes: {},
  lastPlayedAt: {},

  unlock() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx && !this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
    } catch (e) {}

    if (this.unlocked) {
      if (this.enabled) this.ensureBgm();
      return;
    }
    this.unlocked = true;
    if (this.enabled) this.ensureBgm();
  },

  ensureBgm() {
    if (!this.enabled) return;
    if (!this.bgmEl) {
      let idx = 0;
      const a = new Audio();
      a.loop = true;
      a.preload = 'auto';
      a.volume = SOUND_VOLUMES.bgm;
      a.preservesPitch = false;
      a.mozPreservesPitch = false;
      a.webkitPreservesPitch = false;
      a.playbackRate = 0.72;

      a.oncanplaythrough = () => {
        if (!SOUND_URLS.bgm) SOUND_URLS.bgm = a.src;
      };
      a.onerror = () => {
        idx++;
        if (idx < SOUND_EXTS.length) {
          a.src = `./sounds/bgm.${SOUND_EXTS[idx]}`;
          a.load();
          if (this.enabled) a.play().catch(() => {});
        }
      };
      a.src = SOUND_URLS.bgm || `./sounds/bgm.${SOUND_EXTS[0]}`;
      this.bgmEl = a;
    }
    if (this.bgmEl.paused) {
      this.bgmEl.playbackRate = 0.72;
      this.bgmEl.volume = SOUND_VOLUMES.bgm;
      this.bgmEl.play().catch(() => {});
    }
  },

  stopAll() {
    if (this.bgmEl) {
      try { this.bgmEl.pause(); } catch (e) {}
    }
    this.activeNodes.forEach(node => {
      try {
        node.pause();
        node.currentTime = 0;
      } catch (e) {}
    });
    this.activeNodes.clear();
    this.channelNodes = {};
  },

  play(name) {
    if (!this.enabled) return;
    const now = performance.now();
    const cd = SOUND_COOLDOWNS_MS[name] || 0;
    if (cd > 0 && this.lastPlayedAt[name] && (now - this.lastPlayedAt[name]) < cd) {
      return;
    }
    this.lastPlayedAt[name] = now;
    this.ensureBgm();

    // Защита от наложения тревог и аварий
    if (SINGLE_CHANNEL_SOUNDS.has(name) && this.channelNodes[name]) {
      try {
        this.channelNodes[name].pause();
        this.channelNodes[name].currentTime = 0;
      } catch (e) {}
      this.activeNodes.delete(this.channelNodes[name]);
      delete this.channelNodes[name];
    }

    const vol = Math.min(0.28, SOUND_VOLUMES[name] ?? 0.24);
    const cachedUrl = SOUND_URLS[name];
    let idx = 0;
    const a = new Audio();
    a.preload = 'auto';
    a.volume = vol;

    if (PITCH_VARIATION_SOUNDS.has(name)) {
      a.playbackRate = 0.96 + Math.random() * 0.08;
    }

    const cleanup = () => {
      this.activeNodes.delete(a);
      if (this.channelNodes[name] === a) delete this.channelNodes[name];
    };

    a.onended = cleanup;
    a.oncanplay = () => {
      if (!SOUND_URLS[name]) SOUND_URLS[name] = a.currentSrc || a.src;
    };
    a.onerror = () => {
      if (cachedUrl) { cleanup(); return; }
      idx++;
      if (idx < SOUND_EXTS.length) {
        a.src = `./sounds/${name}.${SOUND_EXTS[idx]}`;
        if (this.enabled) a.play().catch(cleanup);
      } else {
        cleanup();
      }
    };

    this.activeNodes.add(a);
    if (SINGLE_CHANNEL_SOUNDS.has(name)) this.channelNodes[name] = a;

    a.src = cachedUrl || `./sounds/${name}.${SOUND_EXTS[0]}`;
    a.play().catch(cleanup);
  }
};

['pointerdown', 'touchstart', 'click'].forEach(evt => {
  window.addEventListener(evt, () => SFX.unlock(), { passive: true });
});

function toggleMusic() {
  SFX.enabled = !SFX.enabled;
  const btn = document.getElementById('bgmBtn');
  if (btn) {
    btn.textContent = SFX.enabled ? '🔊' : '🔇';
    btn.setAttribute('aria-pressed', String(!SFX.enabled));
    btn.title = SFX.enabled ? 'Вимкнути звук' : 'Увімкнути звук';
  }
  if (SFX.enabled) {
    SFX.unlock();
    SFX.ensureBgm();
    SFX.play('button_press');
  } else {
    SFX.stopAll();
  }
}

// =========================================================================
// 4. КАТАЛОГ TYCOON (ЗА ₴ + ПРЕМИУМ-ВСТРОЙКИ ЗА ⭐ STARS)
// =========================================================================
const TYCOON_CATALOG = {
  tpp: {
    title: '🏭 ТЕС, ТЕЦ та підстанції',
    desc: 'Будуйте генеруючі блоки та резервні підстанції на карті. Поруч доступні спец-підсилення за ⭐ Stars.',
    items: [
      {
        id: 'build_tpp', name: 'Енергоблок ТЕС / ТЕЦ',
        asset: 'tpp_in_category_tpp',
        desc: '+22 МВт базової генерації (встановлюється на карту)',
        baseCost: 160, costStep: 70, maxLv: 4
      },
      {
        id: 'build_sub', name: 'Резервна підстанція',
        asset: 'electrical_subsation_in_category_tpp',
        desc: '+2.5с до часу реакції на аварії та +12% міцності мережі',
        baseCost: 140, costStep: 60, maxLv: 4
      },
      {
        id: 'fast_build', isStar: true, starPrice: STAR_PRICES.fast_build,
        name: 'Швидкий монтаж без черги',
        asset: 'star_fast_build',
        desc: 'Миттєвий енергоблок (+25 МВт) та +150 ₴ у бюджет зміни',
        maxLv: 3
      },
      {
        id: 'mobile_turbine', isStar: true, starPrice: STAR_PRICES.mobile_turbine,
        name: 'Мобільна газотурбінна установка',
        asset: 'star_mobile_turbine',
        desc: '+45 МВт стабільної мобільної генерації на всю кампанію',
        maxLv: 1
      }
    ]
  },
  renewables: {
    title: '☀️ Альтернативна енергетика',
    desc: 'Розміщуйте сонячні поля та вітрогенератори безпосередньо на карті.',
    items: [
      {
        id: 'build_solar', name: 'Сонячна електростанція',
        asset: 'solar_panels_in_category_renewables',
        desc: '+16 МВт у світлий час доби (встановлюється на карту)',
        baseCost: 120, costStep: 45, maxLv: 5
      },
      {
        id: 'build_wind', name: 'Вітрогенератор (ВЕС)',
        asset: 'windmills_in_category_renewables',
        desc: '+14 МВт цілодобово, особливо у вітряну погоду',
        baseCost: 135, costStep: 50, maxLv: 5
      }
    ]
  },
  upgrades: {
    title: '⚙️ Апгрейди обладнання та BESS',
    desc: 'Модернізуйте ТЕС, зелену генерацію та ємність промислових накопичувачів.',
    items: [
      {
        id: 'upg_turbine', name: 'Турбіна високого тиску',
        asset: 'upgrade_turbin_tpp_ein_category_upgrades',
        desc: '+18% до виробітку всіх блоків ТЕС/ТЕЦ',
        baseCost: 150, costStep: 80, maxLv: 3
      },
      {
        id: 'upg_filters', name: 'Фільтри та захист котлів',
        asset: 'filters_tpp_in_category_upgrades',
        desc: '-25% частоти аварій від обледеніння та спеки',
        baseCost: 130, costStep: 70, maxLv: 3
      },
      {
        id: 'upg_auto', name: 'Автоматика ТЕС',
        asset: 'automation_tpp_in_category_upgrades',
        desc: 'Плавніша стабілізація частоти 50.00 Hz при піках',
        baseCost: 140, costStep: 75, maxLv: 3
      },
      {
        id: 'upg_trackers', name: 'Сонячні трекери',
        asset: 'upgrade_solar_trackers_in_category',
        desc: '+30% ефективності сонячних панелей',
        baseCost: 125, costStep: 65, maxLv: 2
      },
      {
        id: 'upg_nano', name: 'Нано-покриття панелей',
        asset: 'nanocoating_renewables_in_category_upgrades',
        desc: 'СЕС дають до 80% потужності навіть у грозу та мороз',
        baseCost: 145, costStep: 80, maxLv: 2
      },
      {
        id: 'upg_blades', name: 'Збільшені лопаті ВЕС',
        asset: 'increase_blades_renewables_in_category_upgrades',
        desc: '+35% виробітку вітряків навіть у слабкий вітер',
        baseCost: 145, costStep: 80, maxLv: 2
      },
      {
        id: 'upg_bess_cap', name: 'Додатковий блок BESS',
        asset: 'battery_in_category_upgrades',
        desc: '+12 МВт потужності розряду батареї BESS',
        baseCost: 150, costStep: 75, maxLv: 3
      },
      {
        id: 'upg_cells', name: 'Твердотільні комірки',
        asset: 'cells_in_category_upgrades',
        desc: 'Батарея розряджається повільніше й заряджається швидше',
        baseCost: 165, costStep: 85, maxLv: 2
      }
    ]
  },
  protection: {
    title: '🛡️ Захист від атак та негоди',
    desc: 'Захищайте енергосистему від кібератак, диверсій, повітряних ударів та обледеніння.',
    items: [
      {
        id: 'def_cyber', name: 'Кіберзахист диспетчерської',
        asset: 'cyber_defense_in_category_protection',
        desc: 'Блокує кібератаки та віруси на пульт керування',
        baseCost: 140, costStep: 75, maxLv: 3
      },
      {
        id: 'def_perim', name: 'Фізичний периметр ПС',
        asset: 'physical_perimeter_in_category_protection',
        desc: 'Захищає підстанції від диверсій на землі',
        baseCost: 150, costStep: 80, maxLv: 3
      },
      {
        id: 'def_air', name: 'Приватна ППО об’єктів',
        asset: 'private_air_defense_in_category_protection',
        desc: 'Перехоплює повітряні атаки на ТЕС та підстанції',
        baseCost: 210, costStep: 110, maxLv: 3
      },
      {
        id: 'air_dome', isStar: true, starPrice: STAR_PRICES.air_dome,
        name: 'Купол ППО (100% щит)',
        asset: 'star_air_dome',
        desc: 'Абсолютне перехоплення всіх повітряних атак на енергооб’єкти',
        maxLv: 1
      },
      {
        id: 'anti_ice', isStar: true, starPrice: STAR_PRICES.anti_ice,
        name: 'Антилід на проводах (прогрів ЛЕП)',
        asset: 'star_anti_ice',
        desc: 'Повністю вимикає обледеніння ЛЕП і вдвічі знижує морозне навантаження',
        maxLv: 1
      }
    ]
  }
};

// =========================================================================
// 5. СЛОЖНОСТИ, ПОГОДА И РЕАЛЬНАЯ ГЕОГРАФИЯ 5 ГОРОДОВ + УКРАИНЫ
// =========================================================================
const DIFFICULTIES = {
  easy: {
    id: 'easy', name: 'Легкий', shortDesc: 'Спокійний темп, 16с на загрози',
    startBudget: 450, threatFirstSec: 18, threatGapMin: 24, threatGapRand: 8,
    threatWarnSec: 16, maxSimultaneousThreats: 1,
    inrushAdd: 0.70, inrushDur: 6, minSafeFreq: 49.20,
    patienceDrain: 2.2, weatherSeverity: 0.85, rewardMult: 1.0, attackRate: 0.55
  },
  medium: {
    id: 'medium', name: 'Середній', shortDesc: 'Жваві графіки, відчутна погода',
    startBudget: 380, threatFirstSec: 14, threatGapMin: 18, threatGapRand: 6,
    threatWarnSec: 13, maxSimultaneousThreats: 1,
    inrushAdd: 0.95, inrushDur: 7, minSafeFreq: 49.30,
    patienceDrain: 2.9, weatherSeverity: 1.05, rewardMult: 1.25, attackRate: 0.85
  },
  hard: {
    id: 'hard', name: 'Важкий', shortDesc: 'Сувора погода, атаки, пуск ×2.2',
    startBudget: 320, threatFirstSec: 11, threatGapMin: 14, threatGapRand: 5,
    threatWarnSec: 10.5, maxSimultaneousThreats: 1,
    inrushAdd: 1.20, inrushDur: 8, minSafeFreq: 49.38,
    patienceDrain: 3.6, weatherSeverity: 1.25, rewardMult: 1.6, attackRate: 1.15
  },
  extreme: {
    id: 'extreme', name: 'Дуже важкий', shortDesc: '2 загрози одразу, масовані атаки',
    startBudget: 280, threatFirstSec: 9, threatGapMin: 10, threatGapRand: 4,
    threatWarnSec: 9, maxSimultaneousThreats: 2,
    inrushAdd: 1.45, inrushDur: 9, minSafeFreq: 49.45,
    patienceDrain: 4.4, weatherSeverity: 1.45, rewardMult: 2.2, attackRate: 1.45
  }
};

const WEATHERS = [
  {
    id: 'frost', asset: 'weather_frost',
    plate1: 'icing_nameplate_one', plate2: 'icing_nameplate_two',
    label: 'Мороз -18°C',
    demMult: 1.26, solarMult: 0.45, windBonus: 0, threatRate: 1.20, inrushBonus: 0.15,
    incidentShort: 'Обледеніння ЛЕП',
    bannerText: '❄️ <b>Арктичний мороз -18°C!</b> Обігрівачі підняли навантаження на <b>+26%</b>, на проводах наростає лід!'
  },
  {
    id: 'heat', asset: 'weather_heat',
    plate1: 'ac_surge_nameplate_one', plate2: 'ac_surge_nameplate_two',
    label: 'Спека +38°C',
    demMult: 1.30, solarMult: 1.35, windBonus: 0, threatRate: 1.15, inrushBonus: 0.35,
    incidentShort: 'Пуски кондиціонерів',
    bannerText: '☀️ <b>Аномальна спека +38°C!</b> Масові пуски кондиціонерів (<b>+30%</b> навантаження) та перегрів ТП!'
  },
  {
    id: 'wind', asset: 'weather_wind',
    plate1: 'tree_fall_nameplate_one', plate2: 'tree_fall_nameplate_two',
    label: 'Шквал • Дерева',
    demMult: 1.04, solarMult: 0.80, windBonus: 20, threatRate: 1.55, inrushBonus: 0,
    incidentShort: 'Падіння дерев на ЛЕП',
    bannerText: '💨 <b>Шквальний вітер!</b> Вітряки дають <b>+20 МВт</b>, але падають дерева на ЛЕП — готуйте бригаду!'
  },
  {
    id: 'storm', asset: 'weather_storm',
    plate1: 'lightning_nameplate_one', plate2: 'lightning_nameplate_two',
    label: 'Гроза • Блискавки',
    demMult: 1.08, solarMult: 0.15, windBonus: 6, threatRate: 1.75, inrushBonus: 0.10,
    incidentShort: 'Влучання блискавки',
    bannerText: '⛈️ <b>Сильна гроза!</b> Блискавки б’ють у ЛЕП та підстанції — встигайте <b>скидати напругу</b>!'
  }
];

const REGIONS_DB = {
  kharkiv: {
    oblastName: 'Харківська область',
    cityName: 'м. Харків',
    oblastRivers: [[[0.53,0.11],[0.57,0.22],[0.62,0.34],[0.63,0.48],[0.70,0.61],[0.79,0.74],[0.83,0.81]]],
    oblastOutline: [
      [0.34,0.12],[0.42,0.09],[0.52,0.10],[0.60,0.14],[0.69,0.15],[0.78,0.18],
      [0.86,0.23],[0.91,0.32],[0.92,0.44],[0.88,0.56],[0.87,0.68],[0.81,0.79],
      [0.72,0.86],[0.63,0.89],[0.53,0.87],[0.43,0.84],[0.35,0.77],[0.27,0.72],
      [0.17,0.66],[0.11,0.56],[0.09,0.46],[0.13,0.36],[0.18,0.27],[0.25,0.20]
    ],
    oblastDistricts: [
      { id: 'bohod_r', name: 'Богодухівський', q: 1, mw: 20, poly: [[0.18,0.27],[0.25,0.20],[0.34,0.12],[0.42,0.10],[0.43,0.22],[0.40,0.35],[0.32,0.42],[0.19,0.43],[0.11,0.40],[0.14,0.33]] },
      { id: 'kh_r', name: 'Харківський', q: 0, mw: 34, poly: [[0.42,0.10],[0.53,0.11],[0.58,0.21],[0.57,0.34],[0.52,0.44],[0.41,0.45],[0.38,0.36],[0.43,0.22]] },
      { id: 'chuh_r', name: 'Чугуївський', q: 2, mw: 25, poly: [[0.53,0.11],[0.64,0.15],[0.73,0.18],[0.75,0.31],[0.72,0.47],[0.61,0.52],[0.52,0.44],[0.57,0.34],[0.58,0.21]] },
      { id: 'kup_r', name: 'Куп’янський', q: 3, mw: 23, poly: [[0.73,0.18],[0.86,0.23],[0.91,0.34],[0.92,0.45],[0.87,0.56],[0.76,0.54],[0.72,0.47],[0.75,0.31]] },
      { id: 'izium_r', name: 'Ізюмський', q: 3, mw: 25, poly: [[0.61,0.52],[0.72,0.47],[0.87,0.56],[0.86,0.70],[0.78,0.82],[0.64,0.88],[0.56,0.78],[0.58,0.62]] },
      { id: 'loz_r', name: 'Лозівський', q: 2, mw: 24, poly: [[0.35,0.52],[0.52,0.44],[0.61,0.52],[0.58,0.68],[0.56,0.86],[0.42,0.84],[0.34,0.74],[0.33,0.60]] },
      { id: 'berest_r', name: 'Берестинський', q: 1, mw: 21, poly: [[0.11,0.40],[0.24,0.42],[0.38,0.42],[0.35,0.58],[0.34,0.74],[0.21,0.68],[0.12,0.57],[0.09,0.48]] }
    ],
    cityRivers: [
      [[0.31,0.14],[0.36,0.32],[0.42,0.50],[0.40,0.68],[0.36,0.88]],
      [[0.71,0.16],[0.60,0.32],[0.50,0.44],[0.42,0.51]]
    ],
    cityOutline: [
      [0.44,0.08],[0.56,0.09],[0.64,0.18],[0.74,0.21],[0.84,0.26],[0.89,0.33],
      [0.83,0.41],[0.88,0.49],[0.91,0.58],[0.93,0.69],[0.83,0.77],[0.70,0.79],
      [0.60,0.84],[0.49,0.92],[0.37,0.90],[0.32,0.79],[0.20,0.76],[0.11,0.66],
      [0.09,0.54],[0.12,0.42],[0.21,0.34],[0.27,0.22],[0.35,0.15]
    ],
    districts: [
      {
        id: 'saltiv', name: 'Салтівський', q: 0, mw: 32,
        poly: [
          [0.45,0.48],[0.52,0.47],[0.58,0.43],[0.65,0.37],[0.70,0.29],[0.75,0.21],
          [0.82,0.24],[0.89,0.32],[0.82,0.38],[0.80,0.43],[0.87,0.49],[0.77,0.52],
          [0.68,0.53],[0.61,0.52],[0.60,0.59],[0.54,0.55],[0.49,0.51]
        ],
        micro: ['Північна Салтівка', '522-й мкрн / Піски', '602-й мкрн', 'Західна Салтівка'],
        microSeeds: [[0.78,0.29],[0.65,0.42],[0.78,0.48],[0.53,0.50]]
      },
      {
        id: 'kyiv_kh', name: 'Київський', q: 1, mw: 27,
        poly: [
          [0.45,0.08],[0.56,0.09],[0.63,0.18],[0.74,0.21],[0.69,0.30],[0.63,0.37],
          [0.57,0.43],[0.50,0.47],[0.44,0.46],[0.43,0.34],[0.45,0.21]
        ],
        micro: ['П’ятихатки', 'Жуковського', 'Журавлівка', 'Пушкінська'],
        microSeeds: [[0.50,0.14],[0.58,0.23],[0.60,0.34],[0.49,0.42]]
      },
      {
        id: 'shev_kh', name: 'Шевченківський', q: 2, mw: 28,
        poly: [
          [0.27,0.22],[0.35,0.15],[0.45,0.13],[0.45,0.27],[0.44,0.45],[0.36,0.46],
          [0.26,0.43],[0.21,0.35]
        ],
        micro: ['Олексіївка', 'Павлове Поле', 'Наукова', 'Держпром'],
        microSeeds: [[0.32,0.23],[0.38,0.30],[0.32,0.39],[0.41,0.41]]
      },
      {
        id: 'nemyshl', name: 'Немишлянський', q: 3, mw: 23,
        poly: [
          [0.59,0.52],[0.68,0.53],[0.78,0.51],[0.88,0.50],[0.91,0.58],[0.78,0.61],
          [0.65,0.61],[0.59,0.59]
        ],
        micro: ['Нові Будинки', 'Немишля', 'Салтівське шосе', '606-й мкрн'],
        microSeeds: [[0.65,0.57],[0.74,0.57],[0.83,0.55],[0.70,0.54]]
      },
      {
        id: 'industr_kh', name: 'Індустріальний', q: 3, mw: 27,
        poly: [
          [0.65,0.61],[0.79,0.60],[0.91,0.58],[0.93,0.69],[0.83,0.77],[0.70,0.79],
          [0.64,0.71]
        ],
        micro: ['ХТЗ', 'Рогань', 'Горизонт', 'Східний'],
        microSeeds: [[0.70,0.66],[0.78,0.73],[0.87,0.66],[0.79,0.64]]
      },
      {
        id: 'slobid', name: 'Слобідський', q: 1, mw: 23,
        poly: [
          [0.48,0.52],[0.54,0.55],[0.60,0.59],[0.65,0.62],[0.69,0.79],[0.58,0.84],
          [0.51,0.76],[0.48,0.64]
        ],
        micro: ['Металіст', 'Комунальний', 'Одеська', 'Аеропорт'],
        microSeeds: [[0.53,0.58],[0.59,0.65],[0.55,0.73],[0.62,0.78]]
      },
      {
        id: 'osnov', name: 'Основ’янський', q: 0, mw: 21,
        poly: [
          [0.37,0.55],[0.46,0.51],[0.49,0.64],[0.53,0.80],[0.49,0.92],[0.38,0.90],
          [0.34,0.77],[0.35,0.64]
        ],
        micro: ['Левада', 'Основа', 'Диканівка', 'Жихар'],
        microSeeds: [[0.43,0.58],[0.45,0.69],[0.40,0.78],[0.44,0.87]]
      },
      {
        id: 'novobav', name: 'Новобаварський', q: 2, mw: 21,
        poly: [
          [0.11,0.54],[0.25,0.53],[0.37,0.55],[0.35,0.73],[0.29,0.78],[0.19,0.75],
          [0.11,0.66]
        ],
        micro: ['Москалівка', 'Нова Баварія', 'Гончарівка', 'Липовий Гай'],
        microSeeds: [[0.30,0.58],[0.20,0.62],[0.28,0.70],[0.18,0.70]]
      },
      {
        id: 'kholod', name: 'Холодногірський', q: 1, mw: 22,
        poly: [
          [0.12,0.42],[0.22,0.35],[0.33,0.43],[0.43,0.46],[0.42,0.53],[0.26,0.53],
          [0.11,0.54],[0.09,0.48]
        ],
        micro: ['Сортувальня', 'Залютине', 'Холодна Гора', 'Вокзал'],
        microSeeds: [[0.23,0.41],[0.15,0.48],[0.26,0.49],[0.37,0.49]]
      }
    ]
  },

  kyiv: {
    oblastName: 'Київська область',
    cityName: 'м. Київ',
    oblastRivers: [[[0.45,0.08],[0.48,0.26],[0.51,0.42],[0.57,0.58],[0.68,0.74]]],
    oblastOutline: [
      [0.28,0.10],[0.45,0.07],[0.61,0.12],[0.71,0.22],[0.81,0.34],[0.84,0.49],
      [0.79,0.66],[0.68,0.82],[0.53,0.90],[0.37,0.88],[0.25,0.78],[0.18,0.62],
      [0.15,0.44],[0.19,0.26]
    ],
    oblastDistricts: [
      { id: 'vyshh_r', name: 'Вишгородський', q: 0, mw: 22, poly: [[0.26,0.11],[0.45,0.07],[0.60,0.13],[0.56,0.29],[0.43,0.32],[0.28,0.27]] },
      { id: 'bucha_r', name: 'Бучанський', q: 1, mw: 27, poly: [[0.18,0.26],[0.32,0.26],[0.44,0.32],[0.43,0.47],[0.28,0.50],[0.16,0.45]] },
      { id: 'brov_r', name: 'Броварський', q: 2, mw: 26, poly: [[0.54,0.22],[0.71,0.23],[0.81,0.35],[0.78,0.48],[0.56,0.47],[0.52,0.34]] },
      { id: 'borysp_r', name: 'Бориспільський', q: 3, mw: 26, poly: [[0.55,0.47],[0.78,0.48],[0.83,0.61],[0.72,0.75],[0.58,0.69],[0.53,0.56]] },
      { id: 'fastiv_r', name: 'Фастівський', q: 2, mw: 22, poly: [[0.16,0.45],[0.33,0.48],[0.44,0.47],[0.42,0.62],[0.24,0.65],[0.18,0.56]] },
      { id: 'obukh_r', name: 'Обухівський', q: 0, mw: 24, poly: [[0.43,0.48],[0.55,0.53],[0.63,0.74],[0.53,0.85],[0.42,0.74]] },
      { id: 'bt_r', name: 'Білоцерківський', q: 1, mw: 28, poly: [[0.22,0.64],[0.42,0.62],[0.48,0.79],[0.51,0.89],[0.35,0.88],[0.24,0.76]] }
    ],
    cityRivers: [[[0.49,0.08],[0.51,0.22],[0.53,0.39],[0.56,0.58],[0.62,0.90]]],
    cityOutline: [
      [0.37,0.09],[0.50,0.08],[0.59,0.14],[0.76,0.16],[0.86,0.27],[0.85,0.42],
      [0.88,0.58],[0.84,0.77],[0.67,0.84],[0.61,0.91],[0.48,0.91],[0.36,0.83],
      [0.25,0.72],[0.19,0.60],[0.10,0.50],[0.12,0.34],[0.24,0.24],[0.31,0.16]
    ],
    districts: [
      { id: 'obolon', name: 'Оболонський', q: 0, mw: 28, poly: [[0.35,0.10],[0.49,0.08],[0.52,0.24],[0.52,0.36],[0.38,0.35],[0.26,0.25],[0.30,0.17]], micro: ['Пуща-Водиця', 'Мінський', 'Оболонь', 'Пріорка'] },
      { id: 'desn', name: 'Деснянський', q: 1, mw: 31, poly: [[0.52,0.15],[0.76,0.16],[0.86,0.27],[0.85,0.41],[0.54,0.39],[0.52,0.25]], micro: ['Троєщина', 'Биківня', 'Лісовий', 'Вигурівщина'] },
      { id: 'dnipro_k', name: 'Дніпровський', q: 2, mw: 27, poly: [[0.54,0.39],[0.84,0.41],[0.86,0.55],[0.57,0.57],[0.53,0.47]], micro: ['Воскресенка', 'Русанівка', 'Березняки', 'Дарниця'] },
      { id: 'darn', name: 'Дарницький', q: 3, mw: 32, poly: [[0.57,0.57],[0.88,0.57],[0.84,0.77],[0.67,0.84],[0.60,0.70]], micro: ['Позняки', 'Осокорки', 'Харківський', 'Бортничі'] },
      { id: 'podil', name: 'Подільський', q: 0, mw: 24, poly: [[0.28,0.28],[0.47,0.34],[0.53,0.43],[0.41,0.44],[0.28,0.38]], micro: ['Виноградар', 'Вітряні Гори', 'Куренівка', 'Поділ'] },
      { id: 'sviat', name: 'Святошинський', q: 3, mw: 27, poly: [[0.12,0.34],[0.25,0.27],[0.30,0.43],[0.27,0.57],[0.13,0.54],[0.10,0.46]], micro: ['Академмістечко', 'Святошин', 'Нивки', 'Борщагівка'] },
      { id: 'shev_k', name: 'Шевченківський', q: 1, mw: 26, poly: [[0.29,0.40],[0.48,0.43],[0.51,0.51],[0.37,0.52],[0.29,0.49]], micro: ['Сирець', 'Лук’янівка', 'Татарка', 'Центр'] },
      { id: 'pechersk', name: 'Печерський', q: 0, mw: 25, poly: [[0.46,0.48],[0.55,0.48],[0.58,0.64],[0.47,0.63],[0.45,0.55]], micro: ['Липки', 'Звіринець', 'Печерськ', 'Чорна Гора'] },
      { id: 'solom', name: 'Солом’янський', q: 1, mw: 27, poly: [[0.19,0.54],[0.37,0.51],[0.45,0.62],[0.34,0.69],[0.21,0.63]], micro: ['Шулявка', 'Відрадний', 'Чоколівка', 'Солом’янка'] },
      { id: 'holos', name: 'Голосіївський', q: 2, mw: 28, poly: [[0.25,0.66],[0.47,0.63],[0.58,0.65],[0.62,0.90],[0.48,0.91],[0.34,0.82]], micro: ['Деміївка', 'Теремки', 'Феофанія', 'Корчувате'] }
    ]
  },

  odesa: {
    oblastName: 'Одеська область',
    cityName: 'м. Одеса',
    oblastRivers: [[[0.74,0.46],[0.65,0.56],[0.57,0.69],[0.48,0.84],[0.36,0.91]]],
    oblastOutline: [
      [0.44,0.09],[0.62,0.12],[0.72,0.22],[0.76,0.38],[0.73,0.49],[0.63,0.59],
      [0.54,0.72],[0.44,0.88],[0.28,0.91],[0.17,0.83],[0.21,0.70],[0.34,0.61],
      [0.37,0.48],[0.35,0.32],[0.38,0.18]
    ],
    oblastDistricts: [
      { id: 'podil_r', name: 'Подільський', q: 1, mw: 22, poly: [[0.43,0.10],[0.62,0.12],[0.71,0.23],[0.66,0.34],[0.44,0.33],[0.36,0.24]] },
      { id: 'berez_r', name: 'Березівський', q: 2, mw: 21, poly: [[0.44,0.33],[0.69,0.31],[0.75,0.44],[0.58,0.47],[0.40,0.44]] },
      { id: 'od_r', name: 'Одеський', q: 0, mw: 36, poly: [[0.40,0.44],[0.73,0.44],[0.68,0.56],[0.56,0.60],[0.41,0.56]] },
      { id: 'bd_r', name: 'Білгород-Дністр.', q: 2, mw: 24, poly: [[0.33,0.58],[0.57,0.58],[0.55,0.71],[0.42,0.74],[0.26,0.69]] },
      { id: 'bolhr_r', name: 'Болградський', q: 3, mw: 20, poly: [[0.21,0.69],[0.39,0.71],[0.37,0.83],[0.20,0.81]] },
      { id: 'izm_r', name: 'Ізмаїльський', q: 3, mw: 24, poly: [[0.20,0.81],[0.43,0.74],[0.50,0.84],[0.37,0.91],[0.19,0.86]] }
    ],
    cityRivers: [[[0.74,0.12],[0.65,0.26],[0.59,0.38],[0.70,0.51],[0.69,0.71],[0.59,0.89]]],
    cityOutline: [
      [0.52,0.09],[0.73,0.12],[0.65,0.27],[0.59,0.38],[0.70,0.51],[0.69,0.71],
      [0.59,0.89],[0.38,0.89],[0.30,0.74],[0.20,0.55],[0.25,0.36],[0.41,0.23]
    ],
    districts: [
      { id: 'peresyp', name: 'Пересипський', q: 0, mw: 30, poly: [[0.52,0.09],[0.73,0.12],[0.65,0.28],[0.59,0.38],[0.41,0.37],[0.39,0.24]], micro: ['Котовського', 'Лузанівка', 'Пересип', 'Слобідка'] },
      { id: 'prymor', name: 'Приморський', q: 1, mw: 29, poly: [[0.46,0.37],[0.60,0.38],[0.70,0.51],[0.69,0.66],[0.49,0.65],[0.44,0.50]], micro: ['Центр', 'Молдаванка', 'Фонтан', 'Аркадія'] },
      { id: 'khadzhy', name: 'Хаджибейський', q: 2, mw: 27, poly: [[0.25,0.36],[0.46,0.37],[0.48,0.65],[0.33,0.68],[0.20,0.55]], micro: ['Застава', 'Черемушки', 'Ленселище', 'Ближні Млини'] },
      { id: 'kyiv_od', name: 'Київський', q: 3, mw: 31, poly: [[0.33,0.66],[0.68,0.65],[0.60,0.88],[0.38,0.89],[0.30,0.75]], micro: ['Таїрова', 'Вузівський', 'Шкільний', 'Чорноморка'] }
    ]
  },

  dnipro: {
    oblastName: 'Дніпропетровська область',
    cityName: 'м. Дніпро',
    oblastRivers: [[[0.38,0.17],[0.49,0.29],[0.56,0.44],[0.53,0.62],[0.46,0.80]]],
    oblastOutline: [
      [0.14,0.34],[0.29,0.20],[0.48,0.15],[0.69,0.19],[0.86,0.27],[0.92,0.46],
      [0.85,0.69],[0.72,0.82],[0.52,0.84],[0.34,0.82],[0.16,0.74],[0.10,0.54]
    ],
    oblastDistricts: [
      { id: 'kam_r', name: 'Кам’янський', q: 1, mw: 26, poly: [[0.22,0.24],[0.45,0.16],[0.49,0.38],[0.31,0.44],[0.17,0.38]] },
      { id: 'dn_r', name: 'Дніпровський', q: 0, mw: 36, poly: [[0.45,0.16],[0.66,0.20],[0.68,0.48],[0.49,0.52],[0.46,0.34]] },
      { id: 'pavl_r', name: 'Павлоградський', q: 2, mw: 27, poly: [[0.66,0.20],[0.86,0.28],[0.91,0.48],[0.72,0.52],[0.67,0.36]] },
      { id: 'synel_r', name: 'Синельниківський', q: 3, mw: 23, poly: [[0.66,0.50],[0.90,0.48],[0.85,0.70],[0.71,0.81],[0.60,0.66]] },
      { id: 'nik_r', name: 'Нікопольський', q: 3, mw: 27, poly: [[0.36,0.55],[0.62,0.53],[0.64,0.81],[0.40,0.83]] },
      { id: 'kr_r', name: 'Криворізький', q: 1, mw: 33, poly: [[0.12,0.39],[0.36,0.42],[0.40,0.79],[0.17,0.74],[0.10,0.55]] }
    ],
    cityRivers: [[[0.10,0.37],[0.33,0.41],[0.55,0.44],[0.70,0.54],[0.83,0.78]]],
    cityOutline: [
      [0.23,0.19],[0.49,0.15],[0.74,0.20],[0.89,0.35],[0.91,0.55],[0.82,0.78],
      [0.62,0.86],[0.40,0.85],[0.20,0.74],[0.10,0.56],[0.11,0.36]
    ],
    districts: [
      { id: 'and', name: 'Амур-Нижньодн.', q: 1, mw: 28, poly: [[0.23,0.20],[0.49,0.16],[0.55,0.41],[0.32,0.41],[0.17,0.36]], micro: ['Лівобережний', 'Кам’янський', 'Ломівський', 'Сонячний'] },
      { id: 'ind_dn', name: 'Індустріальний', q: 2, mw: 28, poly: [[0.49,0.16],[0.72,0.20],[0.72,0.43],[0.55,0.42]], micro: ['Калинівський', 'Правда', 'Лівобережний-3', 'Північний'] },
      { id: 'samar', name: 'Самарський', q: 3, mw: 24, poly: [[0.72,0.21],[0.89,0.35],[0.91,0.55],[0.74,0.55],[0.70,0.42]], micro: ['Північний', 'Ігрень', 'Одинківка', 'Придніпровськ'] },
      { id: 'novokod', name: 'Новокодацький', q: 3, mw: 27, poly: [[0.11,0.39],[0.33,0.42],[0.34,0.68],[0.19,0.72],[0.10,0.56]], micro: ['Парус', 'Покровський', 'Червоний Камінь', 'Західний'] },
      { id: 'chechel', name: 'Чечелівський', q: 2, mw: 23, poly: [[0.33,0.43],[0.44,0.44],[0.43,0.76],[0.28,0.74]], micro: ['Робоча', 'Металургів', 'Тітова', 'Краснопілля'] },
      { id: 'cent_dn', name: 'Центральний', q: 0, mw: 24, poly: [[0.43,0.43],[0.55,0.45],[0.53,0.61],[0.43,0.61]], micro: ['Вокзал', 'Озерка', 'Парк Глоби', 'Поля'] },
      { id: 'shev_dn', name: 'Шевченківський', q: 1, mw: 26, poly: [[0.43,0.61],[0.56,0.57],[0.60,0.85],[0.41,0.85]], micro: ['Центр', '12-й квартал', 'Тополя', 'Мирний'] },
      { id: 'sobor', name: 'Соборний', q: 0, mw: 31, poly: [[0.55,0.46],[0.71,0.54],[0.81,0.78],[0.61,0.85],[0.56,0.62]], micro: ['Нагірний', 'Гагаріна', 'Перемога', 'Сокіл'] }
    ]
  },

  donetsk: {
    oblastName: 'Донецька область',
    cityName: 'м. Донецьк',
    oblastRivers: [[[0.26,0.18],[0.44,0.23],[0.60,0.29]], [[0.56,0.52],[0.54,0.70],[0.49,0.88]]],
    oblastOutline: [
      [0.24,0.11],[0.48,0.10],[0.66,0.18],[0.78,0.34],[0.83,0.52],[0.76,0.72],
      [0.58,0.88],[0.38,0.90],[0.24,0.79],[0.17,0.60],[0.16,0.38],[0.20,0.22]
    ],
    oblastDistricts: [
      { id: 'kram_r', name: 'Краматорський', q: 1, mw: 30, poly: [[0.22,0.12],[0.48,0.10],[0.53,0.34],[0.28,0.36],[0.19,0.25]] },
      { id: 'bakh_r', name: 'Бахмутський', q: 2, mw: 24, poly: [[0.48,0.12],[0.67,0.19],[0.73,0.37],[0.52,0.40],[0.50,0.26]] },
      { id: 'pokr_r', name: 'Покровський', q: 2, mw: 28, poly: [[0.17,0.35],[0.44,0.36],[0.45,0.60],[0.20,0.60],[0.16,0.46]] },
      { id: 'don_r', name: 'Донецький', q: 0, mw: 36, poly: [[0.44,0.39],[0.76,0.38],[0.82,0.56],[0.60,0.63],[0.44,0.58]] },
      { id: 'voln_r', name: 'Волноваський', q: 1, mw: 23, poly: [[0.20,0.60],[0.52,0.60],[0.54,0.75],[0.26,0.77]] },
      { id: 'mar_r', name: 'Маріупольський', q: 3, mw: 31, poly: [[0.26,0.76],[0.66,0.68],[0.58,0.88],[0.38,0.90],[0.25,0.82]] }
    ],
    cityRivers: [[[0.52,0.14],[0.53,0.38],[0.51,0.62],[0.49,0.86]]],
    cityOutline: [
      [0.32,0.13],[0.62,0.14],[0.77,0.28],[0.86,0.50],[0.84,0.72],[0.68,0.86],
      [0.42,0.88],[0.22,0.80],[0.12,0.60],[0.15,0.36],[0.24,0.22]
    ],
    districts: [
      { id: 'kyiv_don', name: 'Київський', q: 0, mw: 28, poly: [[0.32,0.14],[0.62,0.15],[0.64,0.36],[0.38,0.37],[0.31,0.26]], micro: ['Путилівка', 'Вітка', 'Гладківка', 'Привокзальний'] },
      { id: 'kuib', name: 'Куйбишевський', q: 1, mw: 25, poly: [[0.17,0.28],[0.35,0.26],[0.40,0.50],[0.19,0.52],[0.14,0.40]], micro: ['Азотний', 'Жовтневий', 'Смолянка', 'Магістральний'] },
      { id: 'vorosh', name: 'Ворошиловський', q: 0, mw: 26, poly: [[0.38,0.37],[0.54,0.36],[0.54,0.54],[0.39,0.54]], micro: ['Центр', 'Донбас-Арена', 'Пушкіна', 'Кальміус'] },
      { id: 'kalin', name: 'Калінінський', q: 2, mw: 27, poly: [[0.54,0.33],[0.76,0.32],[0.82,0.52],[0.54,0.54]], micro: ['Маріїнка', 'Шахтобудівник', 'Медінститут', 'Покровський'] },
      { id: 'bud_d', name: 'Будьоннівський', q: 2, mw: 25, poly: [[0.53,0.54],[0.72,0.53],[0.73,0.80],[0.53,0.81]], micro: ['Квітковий', 'Донський', 'Заперевальна', 'Майський'] },
      { id: 'prolet', name: 'Пролетарський', q: 3, mw: 24, poly: [[0.72,0.52],[0.86,0.52],[0.84,0.74],[0.72,0.80]], micro: ['Східний', 'Чулківка', 'Об’єднаний', 'Моспине'] },
      { id: 'lenin_d', name: 'Ленінський', q: 1, mw: 26, poly: [[0.36,0.54],[0.53,0.54],[0.53,0.85],[0.37,0.84]], micro: ['Боссе', 'Південний', 'Олександрівка', 'Зоряний'] },
      { id: 'kirov_d', name: 'Кіровський', q: 3, mw: 29, poly: [[0.20,0.53],[0.37,0.54],[0.37,0.82],[0.21,0.78]], micro: ['Текстильник', 'Рутченково', 'Бірюзова', 'Семашко'] },
      { id: 'petr_d', name: 'Петровський', q: 3, mw: 23, poly: [[0.12,0.56],[0.22,0.54],[0.23,0.76],[0.13,0.70]], micro: ['Петрівка', 'Трудовські', 'Зелений Гай', 'Тихий'] }
    ]
  }
};

const UKRAINE_MAP = {
  name: 'Енергосистема України',
  rivers: [[[0.45,0.14],[0.48,0.28],[0.57,0.44],[0.64,0.58],[0.56,0.72]]],
  outline: [
    [0.14,0.23],[0.26,0.18],[0.39,0.17],[0.47,0.12],[0.58,0.14],[0.67,0.22],
    [0.77,0.26],[0.88,0.32],[0.93,0.42],[0.88,0.55],[0.77,0.62],[0.67,0.68],
    [0.64,0.75],[0.72,0.82],[0.64,0.89],[0.55,0.84],[0.56,0.74],[0.47,0.72],
    [0.40,0.79],[0.33,0.82],[0.32,0.70],[0.26,0.62],[0.17,0.57],[0.09,0.50],[0.08,0.37]
  ],
  sectors: [
    { id: 'ua_west', name: 'Захід • Львів / Івано-Франківськ', q: 0, mw: 31, poly: [[0.08,0.37],[0.14,0.23],[0.32,0.18],[0.35,0.46],[0.28,0.60],[0.13,0.54]] },
    { id: 'ua_north', name: 'Північ • Київ / Чернігів', q: 1, mw: 35, poly: [[0.32,0.18],[0.47,0.12],[0.63,0.19],[0.62,0.42],[0.35,0.44]] },
    { id: 'ua_east', name: 'Схід • Харків / Дніпро / Донецьк', q: 2, mw: 38, poly: [[0.62,0.21],[0.88,0.32],[0.92,0.45],[0.85,0.59],[0.63,0.62],[0.58,0.42]] },
    { id: 'ua_south', name: 'Південь • Одеса / Крим', q: 3, mw: 33, poly: [[0.31,0.46],[0.60,0.45],[0.68,0.74],[0.64,0.89],[0.55,0.83],[0.35,0.81],[0.30,0.64]] }
  ]
};

// =========================================================================
// 6. СОСТОЯНИЕ ИГРЫ И ГЕОМЕТРИЯ КАРТЫ
// =========================================================================
const QUEUE_CODES = ['1.1', '2.1', '3.2', '4.2'];

const sim = {
  running: false,
  paused: true,
  speedMult: 1,
  stage: 1,
  difficultyKey: 'easy',
  regionKey: 'kharkiv',
  districtIdx: 0,

  sandboxUnlocked: localStorage.getItem('evidkl_sandbox') === '1',
  sandboxActive: false,
  chiefDispatcher: localStorage.getItem('evidkl_chief') === '1',

  timeSec: 0,
  shiftDuration: 110,
  freq: 50.0,
  gridHp: 100,
  trust: 92,
  budget: 450,
  baseGen: 94,
  criticalMw: 18,

  criticalCoverOpen: false,
  criticalOn: true,

  bessPct: 72,
  bessMode: 'idle',
  turbineOn: false,

  euImportTimer: 0,
  revivedThisShift: false,

  upgrades: {},
  mapBuildings: [],

  weatherIdx: 0,
  weatherChangeTimer: 36,
  nextThreatTimer: 18,
  nextAttackTimer: 28,
  inspectedId: null,
  flowPhase: 0,
  bannerTimer: 0,
  lightningFlash: 0,
  interceptFlash: null,
  particles: [],

  queues: [],
  sectors: [],
  outline: [],
  rivers: []
};

function getDiff() { return DIFFICULTIES[sim.difficultyKey] || DIFFICULTIES.easy; }
function getLv(id) { return sim.upgrades[id] || 0; }

function setGameSpeed(spd) {
  SFX.unlock();
  SFX.play('button_press');
  haptic('light');
  sim.speedMult = spd;
  [1, 2, 3, 5].forEach(v => {
    const el = document.getElementById(`spd-${v}`);
    if (el) el.classList.toggle('active', v === spd);
  });
}

function applyBannerImages(p1, p2) {
  const pair = document.getElementById('incidentPair');
  const i1 = document.getElementById('incImgOne');
  const i2 = document.getElementById('incImgTwo');
  if (!pair || !i1 || !i2) return;

  if (p1 && ASSET_URLS[p1]) {
    i1.src = ASSET_URLS[p1];
    i1.style.display = 'block';
  } else {
    i1.removeAttribute('src');
    i1.style.display = 'none';
  }

  if (p2 && ASSET_URLS[p2]) {
    pair.className = 'incident-pair';
    i2.src = ASSET_URLS[p2];
    i2.style.display = 'block';
  } else {
    pair.className = 'incident-pair single';
    i2.removeAttribute('src');
    i2.style.display = 'none';
  }
}

function showIncidentBanner(p1, p2, text, isAttack = false, dur = 4.8) {
  const box = document.getElementById('incidentBanner');
  const txt = document.getElementById('incText');
  lastBannerArgs = { p1, p2 };
  applyBannerImages(p1, p2);
  txt.textContent = text;
  box.className = 'incident-banner show' + (isAttack ? ' attack' : '');
  sim.bannerTimer = dur;
}

// Ручное переключение погоды кликом по иконке в режиме «Пісочниця»
document.getElementById('zoneWeather').addEventListener('click', () => {
  if (!sim.running || sim.paused || !sim.sandboxActive) return;
  SFX.play('button_press');
  sim.weatherIdx = (sim.weatherIdx + 1) % WEATHERS.length;
  const nw = WEATHERS[sim.weatherIdx];
  syncWeatherSprite();
  showIncidentBanner(nw.plate1, nw.plate2, nw.incidentShort, false, 3.6);
  setDistrictNote(`🏖️ <b>Пісочниця:</b> погоду змінено вручну → ${nw.label}`);
});

function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 0.0001) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function clipPolyHalfPlane(poly, a, b, c) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i];
    const p2 = poly[(i + 1) % poly.length];
    const d1 = a * p1[0] + b * p1[1] - c;
    const d2 = a * p2[0] + b * p2[1] - c;
    if (d1 <= 0) out.push(p1);
    if ((d1 <= 0 && d2 > 0) || (d1 > 0 && d2 <= 0)) {
      const t = d1 / (d1 - d2);
      out.push([p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])]);
    }
  }
  return out;
}

function makeVoronoiCell(seeds, idx) {
  let cell = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const s = seeds[idx];
  for (let j = 0; j < seeds.length; j++) {
    if (j === idx) continue;
    const o = seeds[j];
    const a = o[0] - s[0];
    const b = o[1] - s[1];
    const mx = (s[0] + o[0]) * 0.5;
    const my = (s[1] + o[1]) * 0.5;
    cell = clipPolyHalfPlane(cell, a, b, a * mx + b * my);
    if (cell.length < 3) break;
  }
  return cell;
}

function makeSector(id, name, q, mw, poly, forcedCenter = null) {
  let sx = 0, sy = 0;
  poly.forEach(p => { sx += p[0]; sy += p[1]; });
  return {
    id, name, q, mw, poly,
    cx: forcedCenter ? forcedCenter[0] : sx / poly.length,
    cy: forcedCenter ? forcedCenter[1] : sy / poly.length,
    threatTimer: 0, repairTimer: 0, dieselOn: false, incidentReason: '',
    dots: Array.from({ length: 10 }, () => ({
      dx: (Math.random() - 0.5) * 0.08,
      dy: (Math.random() - 0.5) * 0.07
    }))
  };
}

function findSpotInsideMap(index) {
  const candidates = [];
  for (let gx = 0.22; gx <= 0.78; gx += 0.07) {
    for (let gy = 0.24; gy <= 0.78; gy += 0.07) {
      if (pointInPoly(gx, gy, sim.outline)) candidates.push([gx, gy]);
    }
  }
  if (!candidates.length) return [0.46 + (index % 3 - 1) * 0.08, 0.5];
  return candidates[(index * 7 + 3) % candidates.length];
}

function rebuildMapBuildings() {
  const list = [];
  const addItems = (count, asset, label) => {
    for (let i = 0; i < count; i++) {
      const pt = findSpotInsideMap(list.length);
      list.push({ asset, x: pt[0], y: pt[1], label });
    }
  };
  addItems(getLv('build_tpp') + getLv('fast_build'), 'tpp_in_category_tpp', 'ТЕС');
  addItems(getLv('mobile_turbine'), 'star_mobile_turbine', 'МГТУ');
  addItems(getLv('build_sub'), 'electrical_subsation_in_category_tpp', 'ПС');
  addItems(getLv('build_solar'), 'map_solar_panel', 'СЕС');
  addItems(getLv('build_wind'), 'map_windmill', 'ВЕС');
  sim.mapBuildings = list;
}

function buildStageGeometry() {
  const reg = REGIONS_DB[sim.regionKey];
  const dist = reg.districts[sim.districtIdx] || reg.districts[0];

  sim.queues = QUEUE_CODES.map((code, i) => ({
    idx: i, code, on: i < 3, inrushTimer: 0, patience: 90, secOff: i === 3 ? 60 : 0
  }));

  document.getElementById('stageChip').textContent = sim.sandboxActive ? '∞' : `${sim.stage}/4`;
  document.getElementById('diffChip').textContent = sim.sandboxActive
    ? 'Пісочниця'
    : (sim.chiefDispatcher ? `${getDiff().name} ★` : getDiff().name);
  document.getElementById('zoneWeather').classList.toggle('sandbox-clickable', sim.sandboxActive);

  if (sim.stage === 1) {
    document.getElementById('mapTitle').textContent = dist.name;
    let minX = 1, maxX = 0, minY = 1, maxY = 0;
    dist.poly.forEach(p => {
      minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    });
    const wSpan = Math.max(0.05, maxX - minX);
    const hSpan = Math.max(0.05, maxY - minY);
    const scale = Math.min(0.76 / wSpan, 0.70 / hSpan);
    const offX = 0.45 - ((minX + maxX) * 0.5) * scale;
    const offY = 0.50 - ((minY + maxY) * 0.5) * scale;
    const tx = p => [p[0] * scale + offX, p[1] * scale + offY];

    const np = dist.poly.map(tx);
    sim.outline = np;
    sim.rivers = [];

    let seeds = [];
    if (dist.microSeeds && dist.microSeeds.length === 4) {
      seeds = dist.microSeeds.map(tx);
    } else {
      const insidePts = [];
      for (let gx = 0.1; gx <= 0.86; gx += 0.03) {
        for (let gy = 0.1; gy <= 0.9; gy += 0.03) {
          if (pointInPoly(gx, gy, np)) insidePts.push([gx, gy]);
        }
      }
      const cx = insidePts.reduce((a, p) => a + p[0], 0) / Math.max(1, insidePts.length);
      const cy = insidePts.reduce((a, p) => a + p[1], 0) / Math.max(1, insidePts.length);
      const buckets = [[], [], [], []];
      insidePts.forEach(p => {
        const b = (p[0] >= cx ? 1 : 0) + (p[1] >= cy ? 2 : 0);
        buckets[b].push(p);
      });
      seeds = buckets.map(b => b.length
        ? [b.reduce((a, p) => a + p[0], 0) / b.length, b.reduce((a, p) => a + p[1], 0) / b.length]
        : [cx, cy]
      );
    }

    const mNames = dist.micro || ['Північний мкрн', 'Центр', 'Східний мкрн', 'Південний мкрн'];
    sim.sectors = mNames.slice(0, 4).map((nm, i) => {
      const cell = makeVoronoiCell(seeds, i);
      return makeSector(`micro_${i}`, nm, i, 24 + (i % 2) * 4, cell, seeds[i]);
    });
    sim.baseGen = 94;
    sim.criticalMw = 18;
  } else if (sim.stage === 2) {
    document.getElementById('mapTitle').textContent = reg.cityName;
    sim.outline = reg.cityOutline;
    sim.rivers = reg.cityRivers || [];
    sim.sectors = reg.districts.map(d => makeSector(d.id, d.name, d.q, d.mw, d.poly));
    sim.baseGen = 142;
    sim.criticalMw = 22;
  } else if (sim.stage === 3) {
    document.getElementById('mapTitle').textContent = reg.oblastName;
    sim.outline = reg.oblastOutline;
    sim.rivers = reg.oblastRivers || [];
    sim.sectors = reg.oblastDistricts.map(d => makeSector(d.id, d.name, d.q, d.mw, d.poly));
    sim.baseGen = 136;
    sim.criticalMw = 24;
  } else {
    document.getElementById('mapTitle').textContent = UKRAINE_MAP.name;
    sim.outline = UKRAINE_MAP.outline;
    sim.rivers = UKRAINE_MAP.rivers || [];
    sim.sectors = UKRAINE_MAP.sectors.map(d => makeSector(d.id, d.name, d.q, d.mw, d.poly));
    sim.baseGen = 132;
    sim.criticalMw = 26;
  }

  sim.inspectedId = null;
  rebuildMapBuildings();
  sim.particles = Array.from({ length: 32 }, () => ({
    x: Math.random(), y: Math.random(), spd: 0.12 + Math.random() * 0.25, sz: 1.5 + Math.random() * 2
  }));
  updateLensButtons();
  syncWeatherSprite();
  renderBottomControls();
}

function syncWeatherSprite() {
  const w = WEATHERS[sim.weatherIdx] || WEATHERS[0];
  const imgEl = document.getElementById('weatherImg');
  const capEl = document.getElementById('weatherCaption');
  if (imgEl && ASSET_URLS[w.asset]) imgEl.src = ASSET_URLS[w.asset];
  if (capEl) capEl.textContent = sim.sandboxActive ? `${w.label} ↻` : w.label;
}

// =========================================================================
// 7. КАТЕГОРИИ TYCOON, СИТУАТИВНЫЕ STARS В ЛУПЕ И МАГАЗИН
// =========================================================================
function openTycoonCategory(catKey) {
  if (!sim.running) return;
  SFX.unlock();
  SFX.play('button_press');
  haptic('light');
  sim.paused = true;

  const cat = TYCOON_CATALOG[catKey];
  const rowsHtml = cat.items.map(it => {
    const lv = getLv(it.id);
    const maxed = lv >= it.maxLv;
    const src = ASSET_URLS[it.asset] || '';

    if (it.isStar) {
      return `
        <div class="tycoon-item star-item ${lv > 0 ? 'owned' : ''}">
          ${src ? `<img src="${src}" alt="${it.name}">` : `<div></div>`}
          <div class="tycoon-info">
            <b>⭐ ${it.name} (${lv}/${it.maxLv})</b>
            <span>${it.desc}</span>
          </div>
          <button class="tycoon-buy-btn ${maxed ? 'done' : 'star-btn'}" ${maxed ? 'disabled' : ''}
            onclick="buyCategoryStar('${catKey}', '${it.id}')">
            ${maxed ? '✓ АКТИВНО' : `⭐ ${it.starPrice}`}
          </button>
        </div>
      `;
    }

    const cost = it.baseCost + lv * it.costStep;
    const canBuy = !maxed && sim.budget >= cost;
    return `
      <div class="tycoon-item ${lv > 0 ? 'owned' : ''}">
        ${src ? `<img src="${src}" alt="${it.name}">` : `<div></div>`}
        <div class="tycoon-info">
          <b>${it.name} (${lv}/${it.maxLv})</b>
          <span>${it.desc}</span>
        </div>
        <button class="tycoon-buy-btn ${maxed ? 'done' : ''}" ${!canBuy ? 'disabled' : ''}
          onclick="buyTycoonItem('${catKey}', '${it.id}')">
          ${maxed ? '✓ МАКС' : `${cost} ₴`}
        </button>
      </div>
    `;
  }).join('');

  document.getElementById('modalBox').innerHTML = `
    <div class="modal-head">
      <div class="modal-title">${cat.title}</div>
      <span class="map-pill">💰 ${Math.round(sim.budget)} ₴</span>
    </div>
    <div class="modal-desc">${cat.desc}</div>
    <div class="tycoon-grid">${rowsHtml}</div>
    <button class="m-btn secondary" onclick="closeModalResume()">▶ Повернутися за пульт</button>
  `;
  document.getElementById('modalBg').classList.add('open');
}

function buyTycoonItem(catKey, itemId) {
  const cat = TYCOON_CATALOG[catKey];
  const it = cat.items.find(x => x.id === itemId);
  if (!it) return;
  const lv = getLv(it.id);
  const cost = it.baseCost + lv * it.costStep;
  if (lv >= it.maxLv || sim.budget < cost) return;

  sim.budget -= cost;
  sim.upgrades[it.id] = lv + 1;
  SFX.play('switch_on');
  haptic('success');

  if (it.id === 'build_sub') sim.gridHp = Math.min(100, sim.gridHp + 12);
  if (it.id === 'upg_bess_cap') sim.bessPct = Math.min(100, sim.bessPct + 20);

  rebuildMapBuildings();
  syncReserveBtns();
  updateLiveHud();
  openTycoonCategory(catKey);
}

function buyCategoryStar(catKey, itemId) {
  const cat = TYCOON_CATALOG[catKey];
  const it = cat.items.find(x => x.id === itemId);
  if (!it || getLv(it.id) >= it.maxLv) return;

  payWithStars(itemId, () => {
    sim.upgrades[it.id] = getLv(it.id) + 1;
    SFX.play('switch_on');

    if (itemId === 'fast_build') {
      sim.budget += 150;
      setDistrictNote('⭐ <b>Швидкий монтаж завершено!</b> Новий блок (+25 МВт) та +150 ₴ у бюджет.');
    } else if (itemId === 'mobile_turbine') {
      setDistrictNote('⭐ <b>Мобільна газотурбінна установка</b> на чергуванні (+45 МВт)!');
    } else if (itemId === 'air_dome') {
      setDistrictNote('⭐ <b>Купол ППО активовано!</b> 100% захист енергооб’єктів від повітряних ударів.');
    } else if (itemId === 'anti_ice') {
      setDistrictNote('⭐ <b>Антилід ЛЕП активовано!</b> Проводи захищені від обледеніння.');
    }

    rebuildMapBuildings();
    updateLiveHud();
    openTycoonCategory(catKey);
  });
}

function buyLensStar(productId) {
  const sec = getInspected();
  if (productId === 'instant_repair' && (!sec || sec.repairTimer <= 0)) {
    setDistrictNote('ℹ️ Вертоліт-ремонт потрібен, коли обраний вузол знаходиться на ремонті.');
    return;
  }

  payWithStars(productId, () => {
    SFX.play('switch_on');
    if (productId === 'eu_import') {
      sim.euImportTimer = 25;
      setDistrictNote('🇪🇺 <b>Аварійний імпорт з ЄС запущено!</b> +35 МВт на 25 секунд.');
    } else if (productId === 'instant_repair' && sec) {
      sec.repairTimer = 0;
      sec.dieselOn = false;
      sec.incidentReason = '';
      if (sim.queues[sec.q]) sim.queues[sec.q].on = true;
      setDistrictNote(`🚁 <b>Вертоліт енергетиків</b> миттєво відновив <b>${sec.name}</b>!`);
      updateLensButtons();
      renderBottomControls();
    }
    updateLiveHud();
  });
}

function openStarsShop() {
  SFX.unlock();
  SFX.play('button_press');
  sim.paused = true;

  const coinSrc = ASSET_URLS.star_coin_pack || '';
  const sandSrc = ASSET_URLS.star_sandbox_mode || '';
  const chiefSrc = ASSET_URLS.star_chief_dispatcher || '';

  document.getElementById('modalBox').innerHTML = `
    <div class="modal-head">
      <div class="modal-title">⭐ Крамниця «єВідключення»</div>
      <span class="map-pill">💰 ${Math.round(sim.budget)} ₴</span>
    </div>
    <div class="modal-desc">Постійні режими, VIP-статус та швидке поповнення бюджету зміни за Telegram Stars.</div>
    <div class="tycoon-grid">
      <div class="tycoon-item star-item">
        ${coinSrc ? `<img src="${coinSrc}" alt="Скриня бюджету">` : `<div></div>`}
        <div class="tycoon-info">
          <b>Скриня бюджету (+600 ₴)</b>
          <span>Миттєво поповнює касу на поточну зміну для ТЕС, СЕС та ППО</span>
        </div>
        <button class="tycoon-buy-btn star-btn" onclick="buyShopStar('coin_pack')">⭐ ${STAR_PRICES.coin_pack}</button>
      </div>

      <div class="tycoon-item star-item ${sim.sandboxUnlocked ? 'owned' : ''}">
        ${sandSrc ? `<img src="${sandSrc}" alt="Пісочниця">` : `<div></div>`}
        <div class="tycoon-info">
          <b>Режим «Пісочниця»</b>
          <span>Нескінченна гра, 5000 ₴ старту та ручне перемикання погоди кліком</span>
        </div>
        <button class="tycoon-buy-btn ${sim.sandboxUnlocked ? 'done' : 'star-btn'}" ${sim.sandboxUnlocked ? 'disabled' : ''}
          onclick="buyShopStar('sandbox_mode')">
          ${sim.sandboxUnlocked ? '✓ ВІДКРИТО' : `⭐ ${STAR_PRICES.sandbox_mode}`}
        </button>
      </div>

      <div class="tycoon-item star-item ${sim.chiefDispatcher ? 'owned' : ''}">
        ${chiefSrc ? `<img src="${chiefSrc}" alt="Головний диспетчер">` : `<div></div>`}
        <div class="tycoon-info">
          <b>Пакет «Головний диспетчер»</b>
          <span>VIP-значок ★, +25% до всіх премій та авто-балансування батареї BESS</span>
        </div>
        <button class="tycoon-buy-btn ${sim.chiefDispatcher ? 'done' : 'star-btn'}" ${sim.chiefDispatcher ? 'disabled' : ''}
          onclick="buyShopStar('chief_dispatcher')">
          ${sim.chiefDispatcher ? '✓ АКТИВНО' : `⭐ ${STAR_PRICES.chief_dispatcher}`}
        </button>
      </div>
    </div>
    <button class="m-btn secondary" onclick="closeModalResume()">▶ Повернутися за пульт</button>
  `;
  document.getElementById('modalBg').classList.add('open');
}

function buyShopStar(productId) {
  payWithStars(productId, () => {
    SFX.play('switch_on');
    if (productId === 'coin_pack') {
      sim.budget += 600;
      setDistrictNote('💰 <b>Скриня бюджету:</b> +600 ₴ додано на рахунок диспетчера!');
    } else if (productId === 'sandbox_mode') {
      sim.sandboxUnlocked = true;
      localStorage.setItem('evidkl_sandbox', '1');
      setDistrictNote('🏖️ <b>Режим «Пісочниця» розблоковано!</b> Оберіть його у вікні налаштувань зміни.');
    } else if (productId === 'chief_dispatcher') {
      sim.chiefDispatcher = true;
      localStorage.setItem('evidkl_chief', '1');
      setDistrictNote('⭐ <b>Пакет «Головний диспетчер» активовано!</b> Авто-BESS та +25% до премій увімкнено.');
    }
    updateLiveHud();
    openStarsShop();
  });
}

function buyGridRevive() {
  payWithStars('grid_revive', () => {
    sim.revivedThisShift = true;
    sim.gridHp = 68;
    sim.trust = Math.max(55, sim.trust);
    sim.freq = 50.0;
    sim.bessPct = Math.max(50, sim.bessPct);
    sim.euImportTimer = Math.max(sim.euImportTimer, 15);
    sim.sectors.forEach(s => { s.threatTimer = 0; });
    sim.running = true;
    sim.paused = false;
    document.getElementById('consoleShell').classList.remove('low-freq-shake');
    document.getElementById('modalBg').classList.remove('open');
    SFX.play('switch_on');
    setDistrictNote('⭐ <b>Мережу стабілізовано (50.00 Hz)!</b> Зміна продовжується, аварійний імпорт активний 15с.');
    renderBottomControls();
  });
}

// =========================================================================
// 8. БАЛАНС МОЩНОСТИ И УПРАВЛЕНИЕ ТУМБЛЕРАМИ
// =========================================================================
function getHour() {
  return (8 + (sim.timeSec / sim.shiftDuration) * 24) % 24;
}

function getQueueMw(qIdx) {
  const q = sim.queues[qIdx];
  if (!q || !q.on) return 0;
  const w = WEATHERS[sim.weatherIdx];
  const diff = getDiff();
  const h = getHour();
  const peak = (h >= 18 && h <= 22) ? 1.18 : ((h >= 1 && h <= 5) ? 0.80 : 1.0);
  let weatherDem = 1 + (w.demMult - 1) * diff.weatherSeverity;
  if (w.id === 'frost' && getLv('anti_ice') > 0) {
    weatherDem = 1 + (weatherDem - 1) * 0.5;
  }

  let mw = 0;
  sim.sectors.forEach(s => {
    if (s.q === qIdx && s.repairTimer <= 0) mw += s.mw * peak * weatherDem;
  });
  if (q.inrushTimer > 0) {
    const add = diff.inrushAdd + w.inrushBonus;
    mw *= (1 + add * (q.inrushTimer / diff.inrushDur));
  }
  return Math.round(mw);
}

function getGridBalance() {
  const w = WEATHERS[sim.weatherIdx];
  const h = getHour();

  const tppBonus = getLv('build_tpp') * 22 + getLv('fast_build') * 25;
  const turbMult = 1 + getLv('upg_turbine') * 0.18;
  const thermalGen = Math.round((sim.baseGen + tppBonus) * turbMult);

  const mobileTurbGen = getLv('mobile_turbine') * 45;
  const euImportGen = sim.euImportTimer > 0 ? 35 : 0;

  const isDay = (h >= 6.5 && h <= 19.5);
  const dayFactor = isDay ? Math.sin(((h - 6.5) / 13) * Math.PI) : 0;
  const nanoFloor = getLv('upg_nano') > 0 ? (0.45 + getLv('upg_nano') * 0.18) : 0;
  const effSolarMult = Math.max(w.solarMult, nanoFloor);
  const trackerMult = 1 + getLv('upg_trackers') * 0.30;
  const baseSolar = 22 + getLv('build_solar') * 16;
  const solar = Math.round(dayFactor * baseSolar * effSolarMult * trackerMult);

  const bladesMult = 1 + getLv('upg_blades') * 0.35;
  const windGen = Math.round((w.windBonus + getLv('build_wind') * 14) * bladesMult);

  const turb = sim.turbineOn ? 36 : 0;
  const bessPower = 30 + getLv('upg_bess_cap') * 12;
  const bessGen = (sim.bessMode === 'discharge' && sim.bessPct > 1) ? bessPower : 0;
  const bessLoad = (sim.bessMode === 'charge' && sim.bessPct < 99) ? 16 : 0;

  const gen = thermalGen + mobileTurbGen + euImportGen + solar + windGen + turb + bessGen;
  let dem = (sim.criticalOn ? sim.criticalMw : 0) + bessLoad;
  for (let i = 0; i < 4; i++) dem += getQueueMw(i);
  return { gen, dem };
}

function toggleQueue(idx) {
  if (!sim.running || sim.paused) return;
  SFX.unlock();
  const q = sim.queues[idx];
  if (!q) return;

  const diff = getDiff();
  const w = WEATHERS[sim.weatherIdx];
  q.on = !q.on;
  SFX.play(q.on ? 'switch_on' : 'switch_off');
  haptic(q.on ? 'medium' : 'light');

  if (q.on) {
    q.inrushTimer = diff.inrushDur;
    const multTxt = (1 + diff.inrushAdd + w.inrushBonus).toFixed(2);
    if (w.id === 'heat') {
      showIncidentBanner('ac_surge_nameplate_one', 'ac_surge_nameplate_two', `Черга ${q.code}: кондиціонери ×${multTxt}`, false, 3.6);
    } else {
      showIncidentBanner('home_appliance_nameplate', null, `Черга ${q.code}: пусковий струм ×${multTxt}`, false, 3.4);
    }
    setDistrictNote(`⚡ <b>Черга ${q.code}</b> увімкнена — пусковий стрибок від приладів.`);
  } else {
    q.inrushTimer = 0;
    const threatened = sim.sectors.find(s => s.q === idx && s.threatTimer > 0);
    if (threatened) {
      setDistrictNote(`🛡️ <b>${threatened.name}</b> превентивно знеструмлено — чекайте закінчення таймера!`);
    } else {
      setDistrictNote(`🔌 <b>Черга ${q.code}</b> вимкнена для балансу 50.00 Hz.`);
    }
  }
  renderBottomControls();
}

function handleCriticalTap() {
  if (!sim.running || sim.paused) return;
  SFX.unlock();
  if (!sim.criticalCoverOpen) {
    sim.criticalCoverOpen = true;
    SFX.play('cover_flip');
    haptic('light');
    setDistrictNote(`🔓 Кришку <b>Критичної лінії</b> відкрито. Зараз вона <b>УВІМКНЕНА</b>!`);
  } else if (sim.criticalOn) {
    sim.criticalOn = false;
    SFX.play('switch_off');
    haptic('heavy');
    setDistrictNote(`🚨 <b>Критичну лінію вимкнено!</b> Лікарні без світла — довіра падає!`, true);
  } else {
    sim.criticalOn = true;
    sim.criticalCoverOpen = false;
    SFX.play('switch_on');
    haptic('medium');
    setDistrictNote(`🏥 Живлення <b>Критичної лінії</b> відновлено, кришку закрито.`);
  }
  renderBottomControls();
}

function cycleBess() {
  if (!sim.running || sim.paused) return;
  SFX.unlock(); SFX.play('button_press'); haptic('medium');
  const modes = ['idle', 'discharge', 'charge'];
  sim.bessMode = modes[(modes.indexOf(sim.bessMode) + 1) % modes.length];
  syncReserveBtns();
}

function toggleTurbine() {
  if (!sim.running || sim.paused) return;
  SFX.unlock(); SFX.play('button_press'); haptic('medium');
  if (!sim.turbineOn && sim.budget < 25) {
    haptic('error');
    setDistrictNote(`⚠️ Потрібно 25 ₴ для запуску газової турбіни.`, true);
    return;
  }
  sim.turbineOn = !sim.turbineOn;
  if (sim.turbineOn) {
    sim.budget -= 25;
    setDistrictNote(`🔥 <b>Газова турбіна</b> запущена (+36 МВт резерву).`);
  }
  syncReserveBtns();
}

function syncReserveBtns() {
  const bessPower = 30 + getLv('upg_bess_cap') * 12;
  const bBtn = document.getElementById('btnBess');
  const bTag = document.getElementById('bessModeTag');
  bBtn.className = 'reserve-btn' + (sim.bessMode === 'discharge' ? ' active' : (sim.bessMode === 'charge' ? ' charging' : ''));
  bTag.textContent = sim.bessMode === 'discharge' ? `РОЗРЯД +${bessPower}` : (sim.bessMode === 'charge' ? 'ЗАРЯД -16' : 'СТОП');

  const tBtn = document.getElementById('btnTurbine');
  const tTag = document.getElementById('turbModeTag');
  tBtn.className = 'reserve-btn' + (sim.turbineOn ? ' active' : '');
  tTag.textContent = sim.turbineOn ? 'АКТИВНА +36' : 'ВИМК';
}

function setDistrictNote(html, isAlert = false) {
  const el = document.getElementById('districtTag');
  el.innerHTML = html;
  el.classList.toggle('alert', isAlert);
}

function getInspected() { return sim.sectors.find(s => s.id === sim.inspectedId) || null; }
function closeLens() { sim.inspectedId = null; updateLensButtons(); }
function updateLensButtons() {
  const sec = getInspected();
  const show = Boolean(sec && (sec.threatTimer > 0 || sec.repairTimer > 0));
  document.getElementById('lensControls').classList.toggle('show', show);
  document.getElementById('districtTag').classList.toggle('narrow', show);
  const heliBtn = document.getElementById('btnLensHelicopter');
  if (heliBtn) heliBtn.style.display = (sec && sec.repairTimer > 0) ? 'flex' : 'none';
}

function lensShedVoltage() {
  const sec = getInspected();
  if (!sec) return;
  SFX.play('button_press');
  const q = sim.queues[sec.q];
  if (q && q.on) toggleQueue(sec.q);
  else setDistrictNote(`🛡️ Вузол <b>${sec.name}</b> вже знеструмлено.`);
}

function lensSendCrew() {
  const sec = getInspected();
  if (!sec || sec.repairTimer <= 0) {
    setDistrictNote(`ℹ️ Бригада потрібна, коли вузол вже на ремонті.`);
    return;
  }
  SFX.play('button_press');
  if (sim.budget < 70) { haptic('error'); setDistrictNote(`⚠️ Потрібно 70 ₴ для бригади.`, true); return; }
  sim.budget -= 70;
  sec.repairTimer = Math.max(2, sec.repairTimer * 0.4);
  haptic('success');
  setDistrictNote(`🚐 Бригада прибула в <b>${sec.name}</b> — ремонт прискорено!`);
}

function lensStartDiesel() {
  const sec = getInspected();
  if (!sec || sec.repairTimer <= 0 || sec.dieselOn) {
    setDistrictNote(`ℹ️ Дизель вмикається під час ремонту магістралі.`);
    return;
  }
  SFX.play('button_press');
  if (sim.budget < 90) { haptic('error'); setDistrictNote(`⚠️ Потрібно 90 ₴ для дизеля.`, true); return; }
  sim.budget -= 90;
  sec.dieselOn = true;
  haptic('success');
  setDistrictNote(`⛽ Острівний дизель живить <b>${sec.name}</b>!`);
}

// =========================================================================
// 9. СИМУЛЯЦИЯ СМЕНЫ (1x/2x/3x/5x, ПОГОДА, АТАКИ, АНТИЛЁД, КУПОЛ ПВО)
// =========================================================================
let overloadSoundCd = 0;
let alarmSoundCd = 0;

function updateSimulation(rawDt) {
  if (!sim.running || sim.paused) return;

  const dt = rawDt * sim.speedMult;
  const diff = getDiff();
  const w = WEATHERS[sim.weatherIdx];

  sim.timeSec += dt;
  sim.flowPhase += dt * 36;
  if (overloadSoundCd > 0) overloadSoundCd -= rawDt;
  if (alarmSoundCd > 0) alarmSoundCd -= rawDt;
  if (sim.lightningFlash > 0) sim.lightningFlash = Math.max(0, sim.lightningFlash - rawDt * 2.8);
  if (sim.interceptFlash && sim.interceptFlash.timer > 0) {
    sim.interceptFlash.timer -= rawDt;
    if (sim.interceptFlash.timer <= 0) sim.interceptFlash = null;
  }

  // Таймер импорта из ЕС (в реальных секундах)
  if (sim.euImportTimer > 0) {
    sim.euImportTimer = Math.max(0, sim.euImportTimer - rawDt);
    document.getElementById('euImportPill').classList.toggle('show', sim.euImportTimer > 0);
    document.getElementById('euImportSec').textContent = Math.ceil(sim.euImportTimer);
  } else {
    document.getElementById('euImportPill').classList.remove('show');
  }

  // Авто-BESS из пакета «Головний диспетчер»
  if (sim.chiefDispatcher) {
    if (sim.freq < 49.65 && sim.bessPct > 5 && sim.bessMode !== 'discharge') {
      sim.bessMode = 'discharge';
      syncReserveBtns();
    } else if (sim.freq > 50.35 && sim.bessPct < 95 && sim.bessMode !== 'charge') {
      sim.bessMode = 'charge';
      syncReserveBtns();
    } else if (sim.freq >= 49.85 && sim.freq <= 50.15 && sim.bessMode !== 'idle') {
      sim.bessMode = 'idle';
      syncReserveBtns();
    }
  }

  sim.particles.forEach(p => {
    if (w.id === 'frost') { p.y += p.spd * 0.45 * dt; p.x += Math.sin(sim.timeSec * 2 + p.y * 8) * 0.04 * dt; }
    else if (w.id === 'wind') { p.x += p.spd * 2.2 * dt; p.y += p.spd * 0.35 * dt; }
    else if (w.id === 'storm') { p.y += p.spd * 2.5 * dt; p.x += p.spd * 0.4 * dt; }
    else { p.y -= p.spd * 0.25 * dt; }
    if (p.y > 1) p.y = 0; if (p.y < 0) p.y = 1;
    if (p.x > 1) p.x = 0; if (p.x < 0) p.x = 1;
  });
  if (w.id === 'storm' && Math.random() < dt * 0.18) sim.lightningFlash = 0.85;

  if (sim.bannerTimer > 0) {
    sim.bannerTimer -= rawDt;
    if (sim.bannerTimer <= 0) document.getElementById('incidentBanner').classList.remove('show');
  }

  if (!sim.sandboxActive && sim.timeSec >= sim.shiftDuration) {
    finishStage(true);
    return;
  }

  if (!sim.sandboxActive) {
    sim.weatherChangeTimer -= dt;
    if (sim.weatherChangeTimer <= 0) {
      sim.weatherIdx = (sim.weatherIdx + 1) % WEATHERS.length;
      sim.weatherChangeTimer = 34;
      const nw = WEATHERS[sim.weatherIdx];
      syncWeatherSprite();
      showIncidentBanner(nw.plate1, nw.plate2, nw.incidentShort, false, 4.5);
      setDistrictNote(nw.bannerText, nw.id === 'storm');
    }
  }

  const cellFactor = getLv('upg_cells') > 0 ? (1 - getLv('upg_cells') * 0.28) : 1;
  if (sim.bessMode === 'discharge') {
    sim.bessPct = Math.max(0, sim.bessPct - 3.8 * cellFactor * dt);
    if (sim.bessPct <= 0.5) { sim.bessMode = 'idle'; syncReserveBtns(); }
  } else if (sim.bessMode === 'charge') {
    sim.bessPct = Math.min(100, sim.bessPct + (4.5 / cellFactor) * dt);
    if (sim.bessPct >= 99.5) { sim.bessMode = 'idle'; syncReserveBtns(); }
  }
  if (sim.turbineOn) {
    sim.budget = Math.max(0, sim.budget - 1.1 * dt);
    if (sim.budget <= 0) { sim.turbineOn = false; syncReserveBtns(); }
  }

  sim.queues.forEach((q, idx) => {
    if (q.inrushTimer > 0) q.inrushTimer = Math.max(0, q.inrushTimer - dt);
    const dieselActive = sim.sectors.some(s => s.q === idx && s.dieselOn);
    if (q.on || dieselActive) {
      q.patience = Math.min(100, q.patience + 4.5 * dt);
      q.secOff = Math.max(0, q.secOff - 5 * dt);
    } else {
      q.patience = Math.max(0, q.patience - diff.patienceDrain * dt);
      q.secOff += 6 * dt;
      if (q.patience <= 0 && !sim.sandboxActive) sim.trust = Math.max(0, sim.trust - 1.9 * dt);
    }
  });

  if (!sim.criticalOn && !sim.sandboxActive) sim.trust = Math.max(0, sim.trust - 6.0 * dt);

  // 1) Погодные угрозы
  const filterMult = Math.max(0.4, 1 - getLv('upg_filters') * 0.25);
  const subBonusSec = getLv('build_sub') * 2.5;
  const activeThreatsCount = sim.sectors.filter(s => s.threatTimer > 0).length;

  if (activeThreatsCount < diff.maxSimultaneousThreats) {
    sim.nextThreatTimer -= dt * w.threatRate * filterMult;
    if (sim.nextThreatTimer <= 0) {
      sim.nextThreatTimer = diff.threatGapMin + Math.random() * diff.threatGapRand;

      if (w.id === 'frost' && getLv('anti_ice') > 0) {
        showIncidentBanner('icing_nameplate_one', 'star_anti_ice', 'Антилід розтопив лід на ЛЕП!', false, 4.0);
        setDistrictNote('🔥 <b>Антилід ЛЕП</b> автоматично прогрів проводи — аварії уникнуто!');
      } else {
        const ok = sim.sectors.filter(s => s.threatTimer <= 0 && s.repairTimer <= 0);
        if (ok.length > 0) {
          const target = ok[Math.floor(Math.random() * ok.length)];
          target.threatTimer = diff.threatWarnSec + subBonusSec;
          target.incidentReason = w.incidentShort;
          if (w.id === 'storm') sim.lightningFlash = 0.95;
          if (alarmSoundCd <= 0) { SFX.play('alarm'); alarmSoundCd = 5; }
          haptic('warning');
          showIncidentBanner(w.plate1, w.plate2, `${target.name}: ${w.incidentShort}`, false, 4.5);
          setDistrictNote(
            `⚠️ <b>${target.name} (${w.incidentShort}):</b> натисніть на червону точку або вимкніть <b>Чергу ${QUEUE_CODES[target.q]}</b>!`,
            true
          );
          renderBottomControls();
        }
      }
    }
  }

  // 2) Внешние атаки (Кибератака / Диверсия и воздушные удары)
  sim.nextAttackTimer -= dt * diff.attackRate;
  if (sim.nextAttackTimer <= 0) {
    sim.nextAttackTimer = 32 + Math.random() * 12;
    const isCyber = Math.random() < 0.5;
    if (isCyber) {
      const cyberDef = getLv('def_cyber');
      if (cyberDef > 0 && Math.random() < 0.35 + cyberDef * 0.22) {
        showIncidentBanner('type_of_attack_cyber_attack', 'cyber_defense_in_category_protection', 'Кібератаку відбито захистом!', false, 4.5);
        setDistrictNote(`🛡️ <b>Кіберзахист</b> заблокував спробу злому терміналу!`);
      } else {
        const rIdx = Math.floor(Math.random() * 4);
        sim.queues[rIdx].on = !sim.queues[rIdx].on;
        if (alarmSoundCd <= 0) { SFX.play('alarm'); alarmSoundCd = 5; }
        haptic('error');
        showIncidentBanner('type_of_attack_cyber_attack', null, `Кібератака! Збій Черги ${QUEUE_CODES[rIdx]}`, true, 5.0);
        setDistrictNote(`👾 <b>Кібератака!</b> Вірус перемкнув <b>Чергу ${QUEUE_CODES[rIdx]}</b>! Встановіть Кіберзахист.`, true);
        renderBottomControls();
      }
    } else {
      const ok = sim.sectors.filter(s => s.threatTimer <= 0 && s.repairTimer <= 0);
      if (ok.length > 0) {
        const target = ok[Math.floor(Math.random() * ok.length)];
        const hasDome = getLv('air_dome') > 0;
        const airDef = getLv('def_air');
        const perimDef = getLv('def_perim');
        const blockChance = hasDome ? 1.0 : Math.min(0.92, airDef * 0.32 + perimDef * 0.22);

        if (blockChance > 0 && Math.random() < blockChance) {
          const defAsset = hasDome ? 'star_air_dome'
            : (airDef >= perimDef ? 'private_air_defense_in_category_protection' : 'physical_perimeter_in_category_protection');
          sim.interceptFlash = { x: target.cx, y: target.cy, timer: 2.4, isDome: hasDome };
          haptic('success');
          showIncidentBanner('type_of_attack_sabotage', defAsset, hasDome ? `Купол ППО захистив ${target.name}!` : `Атаку на ${target.name} відбито!`, false, 4.5);
          setDistrictNote(hasDome ? `🛡️ <b>Купол ППО</b> повністю перехопив удар по <b>${target.name}</b>!` : `🛡️ <b>Приватна ППО / Периметр</b> захистили <b>${target.name}</b>!`);
        } else {
          target.threatTimer = Math.max(8, diff.threatWarnSec - 2 + subBonusSec);
          target.incidentReason = 'Атака на енергооб’єкт';
          if (alarmSoundCd <= 0) { SFX.play('alarm'); alarmSoundCd = 5; }
          haptic('error');
          showIncidentBanner('type_of_attack_sabotage', null, `Атака на ${target.name}! Скиньте напругу!`, true, 5.0);
          setDistrictNote(`🚨 <b>Атака на ${target.name}!</b> Натисніть на вузол і скиньте напругу!`, true);
          renderBottomControls();
        }
      }
    }
  }

  sim.sectors.forEach(s => {
    if (s.threatTimer > 0) {
      s.threatTimer -= dt;
      if (s.threatTimer <= 0) {
        s.threatTimer = 0;
        const q = sim.queues[s.q];
        if (!q.on) {
          s.repairTimer = 4;
          const chiefMult = sim.chiefDispatcher ? 1.25 : 1.0;
          const bonus = Math.round(120 * diff.rewardMult * chiefMult);
          sim.budget += bonus;
          sim.trust = Math.min(100, sim.trust + 4);
          haptic('success');
          setDistrictNote(`🛡️ Превентивне розвантаження врятувало <b>${s.name}</b> (+${bonus} ₴).`);
        } else {
          q.on = false;
          q.inrushTimer = 0;
          s.repairTimer = 15;
          if (!sim.sandboxActive) {
            sim.gridHp = Math.max(0, sim.gridHp - 15);
            sim.trust = Math.max(0, sim.trust - 5);
          }
          SFX.play('transformer_breakdown');
          haptic('error');
          setDistrictNote(`💥 <b>Аварія (${s.name}):</b> ${s.incidentReason}! Натисніть на район для виклику бригади.`, true);
          renderBottomControls();
        }
        updateLensButtons();
      }
    }

    if (s.repairTimer > 0) {
      s.repairTimer = Math.max(0, s.repairTimer - dt);
      if (s.repairTimer === 0) {
        s.dieselOn = false;
        s.incidentReason = '';
        setDistrictNote(`✅ <b>${s.name}</b> відновлено!`);
        updateLensButtons();
      }
    }
  });

  const { gen, dem } = getGridBalance();
  const autoDamp = 1 + getLv('upg_auto') * 0.25;
  const targetFreq = Math.max(48.1, Math.min(51.5, 50.0 + ((gen - dem) / (92 * autoDamp)) * 1.60));
  sim.freq += (targetFreq - sim.freq) * Math.min(1, dt * 2.3);

  const shell = document.getElementById('consoleShell');
  if (sim.freq < diff.minSafeFreq) {
    if (!sim.sandboxActive) {
      sim.gridHp = Math.max(0, sim.gridHp - ((diff.minSafeFreq - sim.freq) * 14 + 4) * dt);
    }
    shell.classList.add('low-freq-shake');
    if (overloadSoundCd <= 0) { SFX.play('spark_overload'); overloadSoundCd = 3.5; }
  } else {
    shell.classList.remove('low-freq-shake');
    if (sim.freq <= 50.75) sim.gridHp = Math.min(100, sim.gridHp + 2.4 * dt);
  }

  if (!sim.sandboxActive) {
    if (sim.gridHp <= 0) finishStage(false, `Частота впала нижче ${diff.minSafeFreq.toFixed(2)} Hz і стався блекаут.`);
    else if (sim.trust <= 0) finishStage(false, 'Рейтинг довіри мешканців впав до нуля.');
  }
}

// =========================================================================
// 10. CANVAS-КАРТА (ОБЪЕКТЫ, ПЕРЕЛИВ ТОКА, ПОГОДА, КУПОЛ ПВО, ЛУПА)
// =========================================================================
const canvas = document.getElementById('mapCanvas');
const ctx = canvas.getContext('2d');
let cw = 340, ch = 360;

function resizeCanvas() {
  const r = canvas.parentElement.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cw = Math.max(200, r.width);
  ch = Math.max(200, r.height);
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resizeCanvas);
if (typeof ResizeObserver === 'function' && canvas.parentElement) {
  new ResizeObserver(() => resizeCanvas()).observe(canvas.parentElement);
}
resizeCanvas();

canvas.addEventListener('pointerdown', e => {
  if (!sim.running || sim.paused) return;
  const r = canvas.getBoundingClientRect();
  const nx = (e.clientX - r.left) / r.width;
  const ny = (e.clientY - r.top) / r.height;

  let best = null;
  if (sim.stage === 1) {
    if (pointInPoly(nx, ny, sim.outline)) {
      let bestD = Infinity;
      sim.sectors.forEach(s => {
        const d = Math.hypot(nx - s.cx, ny - s.cy);
        if (d < bestD) { bestD = d; best = s; }
      });
    }
  } else {
    best = sim.sectors.find(s => pointInPoly(nx, ny, s.poly)) || null;
  }

  if (!best) {
    let bestD = 0.16;
    sim.sectors.forEach(s => {
      const d = Math.hypot(nx - s.cx, ny - s.cy);
      if (d < bestD) { bestD = d; best = s; }
    });
  }

  if (best) {
    SFX.unlock(); SFX.play('button_press'); haptic('light');
    sim.inspectedId = (sim.inspectedId === best.id) ? null : best.id;
    updateLensButtons();
    if (sim.inspectedId) {
      const st = best.threatTimer > 0
        ? `⚠️ ${best.incidentReason} (${Math.ceil(best.threatTimer)}с) — натисніть «Скинути напругу»!`
        : (best.repairTimer > 0 ? `🔧 Ремонт ${Math.ceil(best.repairTimer)}с` : `У нормі (Черга ${QUEUE_CODES[best.q]})`);
      setDistrictNote(`🔍 <b>${best.name}:</b> ${st}`, best.threatTimer > 0);
    }
  } else if (sim.inspectedId) {
    closeLens();
  }
});

function tracePolyPath(pts) {
  if (!pts || pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0] * cw, pts[0][1] * ch);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * cw, pts[i][1] * ch);
  ctx.closePath();
}

function drawPoly(pts, fill, stroke, lw = 1.4) {
  if (!pts || pts.length < 3) return;
  tracePolyPath(pts);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

function renderMap() {
  ctx.clearRect(0, 0, cw, ch);
  ctx.fillStyle = 'rgba(7, 8, 10, 0.76)';
  ctx.fillRect(0, 0, cw, ch);

  ctx.strokeStyle = 'rgba(217, 160, 102, 0.05)';
  ctx.lineWidth = 1;
  for (let x = 0; x < cw; x += 26) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ch); ctx.stroke(); }
  for (let y = 0; y < ch; y += 26) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cw, y); ctx.stroke(); }

  drawPoly(sim.outline, 'rgba(18, 17, 15, 0.90)', null);

  ctx.save();
  if (sim.stage === 1 && sim.outline.length >= 3) {
    tracePolyPath(sim.outline);
    ctx.clip();
  }

  sim.sectors.forEach(s => {
    const q = sim.queues[s.q];
    const lit = (q && q.on && s.repairTimer <= 0) || s.dieselOn;
    const fill = s.threatTimer > 0 ? 'rgba(239, 68, 68, 0.26)'
      : (s.repairTimer > 0 && !s.dieselOn ? 'rgba(90, 20, 15, 0.36)'
      : (lit ? 'rgba(245, 158, 11, 0.14)' : 'rgba(11, 12, 15, 0.84)'));
    const stroke = s.threatTimer > 0 ? '#ef4444'
      : (lit ? 'rgba(251, 191, 36, 0.42)' : 'rgba(140, 122, 100, 0.25)');
    drawPoly(s.poly, fill, stroke, 1.2);

    if (lit) {
      s.dots.forEach(d => {
        const px = s.cx + d.dx, py = s.cy + d.dy;
        const okInside = sim.stage === 1
          ? (pointInPoly(px, py, sim.outline) && pointInPoly(px, py, s.poly))
          : pointInPoly(px, py, s.poly);
        if (okInside) {
          ctx.fillStyle = (q && q.inrushTimer > 0) ? '#fef08a' : 'rgba(251, 191, 36, 0.85)';
          ctx.fillRect(px * cw, py * ch, 2.3, 2.3);
        }
      });
    }
  });
  ctx.restore();

  drawPoly(sim.outline, null, 'rgba(245, 185, 110, 0.65)', 2.1);

  if (sim.rivers && sim.rivers.length) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    sim.rivers.forEach(rv => {
      if (rv.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(rv[0][0] * cw, rv[0][1] * ch);
      for (let i = 1; i < rv.length; i++) ctx.lineTo(rv[i][0] * cw, rv[i][1] * ch);
      ctx.stroke();
    });
    ctx.restore();
  }

  const hubX = (sim.sectors.reduce((a, s) => a + s.cx, 0) / Math.max(1, sim.sectors.length)) * cw;
  const hubY = (sim.sectors.reduce((a, s) => a + s.cy, 0) / Math.max(1, sim.sectors.length)) * ch;

  sim.sectors.forEach(s => {
    const q = sim.queues[s.q];
    const sx = s.cx * cw, sy = s.cy * ch;
    const active = (q && q.on && s.repairTimer <= 0) || s.dieselOn;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(hubX, hubY);
    const midX = (hubX + sx) * 0.5 + (sy - hubY) * 0.09;
    const midY = (hubY + sy) * 0.5 - (sx - hubX) * 0.09;
    ctx.quadraticCurveTo(midX, midY, sx, sy);

    if (active) {
      ctx.strokeStyle = s.threatTimer > 0 ? 'rgba(239, 68, 68, 0.7)' : 'rgba(245, 158, 11, 0.40)';
      ctx.lineWidth = (q && q.inrushTimer > 0) ? 3.2 : 2.0;
      ctx.shadowColor = s.threatTimer > 0 ? '#ef4444' : '#f59e0b';
      ctx.shadowBlur = 8;
      ctx.stroke();

      ctx.setLineDash([10, 15]);
      ctx.lineDashOffset = -sim.flowPhase * (q && q.inrushTimer > 0 ? 1.7 : 1.0);
      ctx.strokeStyle = (q && q.inrushTimer > 0) ? '#ffffff' : '#fde68a';
      ctx.lineWidth = 1.7;
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(110, 98, 86, 0.25)';
      ctx.lineWidth = 1.0;
      ctx.stroke();
    }
    ctx.restore();
  });

  sim.mapBuildings.forEach(b => {
    const bx = b.x * cw, by = b.y * ch;
    const img = ASSETS[b.asset];
    if (img) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.drawImage(img, bx - 13, by - 13, 26, 26);
      ctx.restore();
    }
  });

  if (sim.interceptFlash) {
    const ix = sim.interceptFlash.x * cw, iy = sim.interceptFlash.y * ch;
    ctx.save();
    ctx.strokeStyle = sim.interceptFlash.isDome ? 'rgba(250, 204, 21, 0.95)' : 'rgba(253, 230, 138, 0.85)';
    ctx.fillStyle = sim.interceptFlash.isDome ? 'rgba(250, 204, 21, 0.16)' : 'transparent';
    ctx.lineWidth = sim.interceptFlash.isDome ? 2.5 : 2;
    ctx.beginPath();
    ctx.arc(ix, iy, (sim.interceptFlash.isDome ? 28 : 22) * (1.2 - sim.interceptFlash.timer * 0.25), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  const w = WEATHERS[sim.weatherIdx];
  ctx.save();
  if (w.id === 'frost') {
    ctx.fillStyle = 'rgba(186, 230, 253, 0.45)';
    sim.particles.forEach(p => { ctx.beginPath(); ctx.arc(p.x * cw, p.y * ch, p.sz * 0.75, 0, Math.PI * 2); ctx.fill(); });
  } else if (w.id === 'wind') {
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.22)';
    ctx.lineWidth = 1.1;
    sim.particles.forEach(p => { ctx.beginPath(); ctx.moveTo(p.x * cw, p.y * ch); ctx.lineTo(p.x * cw + 22, p.y * ch + 4); ctx.stroke(); });
  } else if (w.id === 'storm') {
    ctx.strokeStyle = 'rgba(147, 197, 253, 0.28)';
    ctx.lineWidth = 1;
    sim.particles.forEach(p => { ctx.beginPath(); ctx.moveTo(p.x * cw, p.y * ch); ctx.lineTo(p.x * cw + 4, p.y * ch + 14); ctx.stroke(); });
    if (sim.lightningFlash > 0) {
      ctx.fillStyle = `rgba(254, 243, 199, ${sim.lightningFlash * 0.22})`;
      ctx.fillRect(0, 0, cw, ch);
    }
  }
  ctx.restore();

  sim.sectors.forEach(s => {
    const q = sim.queues[s.q];
    const sx = s.cx * cw, sy = s.cy * ch;
    const active = (q && q.on && s.repairTimer <= 0) || s.dieselOn;

    ctx.save();
    if (s.threatTimer > 0 || s.repairTimer > 0) {
      const pulse = 1 + Math.sin(performance.now() * 0.012) * 0.25;
      ctx.strokeStyle = s.threatTimer > 0 ? '#ef4444' : '#f59e0b';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sx, sy, 13 * pulse, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = s.threatTimer > 0 ? '#ef4444' : '#fde047';
      ctx.shadowColor = '#f59e0b'; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.arc(sx, sy, 5, 0, Math.PI * 2); ctx.fill();

      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(10, 8, 8, 0.90)';
      ctx.fillRect(sx - 26, sy - 27, 52, 14);
      ctx.fillStyle = s.threatTimer > 0 ? '#fca5a5' : '#fde68a';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(s.threatTimer > 0 ? `⚠️ ${Math.ceil(s.threatTimer)}с` : `🔧 ${Math.ceil(s.repairTimer)}с`, sx, sy - 17);
    } else if (active) {
      ctx.fillStyle = '#fde68a';
      ctx.shadowColor = '#f59e0b'; ctx.shadowBlur = 6;
      ctx.beginPath(); ctx.arc(sx, sy, 3.2, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    ctx.fillStyle = active ? '#f3e6d3' : '#85796c';
    ctx.font = 'bold 9px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(s.name, sx, sy + 14);
  });

  ctx.save();
  ctx.fillStyle = '#12100e';
  ctx.strokeStyle = sim.freq < getDiff().minSafeFreq ? '#ef4444' : '#f59e0b';
  ctx.shadowColor = '#f59e0b'; ctx.shadowBlur = 8;
  ctx.lineWidth = 1.8;
  ctx.beginPath(); ctx.arc(hubX, hubY, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fde68a';
  ctx.font = 'bold 9.5px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('⚡', hubX, hubY + 3.5);
  ctx.restore();

  const insp = getInspected();
  if (insp) {
    const tx = insp.cx * cw, ty = insp.cy * ch;
    const r = 40;
    const lx = Math.min(cw - r - 60, Math.max(r + 18, tx > cw * 0.45 ? tx - 50 : tx + 50));
    const ly = Math.min(ch - r - 72, Math.max(r + 36, ty - 20));

    ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(lx, ly); ctx.stroke();

    ctx.save();
    ctx.beginPath(); ctx.arc(lx, ly, r, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = 'rgba(9, 9, 11, 0.94)';
    ctx.fillRect(lx - r, ly - r, r * 2, r * 2);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fde68a';
    ctx.font = 'bold 8.5px sans-serif';
    ctx.fillText(insp.name, lx, ly - 15);

    if (insp.threatTimer > 0) {
      ctx.fillStyle = '#f87171';
      ctx.font = 'bold 9px sans-serif';
      ctx.fillText(`⚠️ ${Math.ceil(insp.threatTimer)}с`, lx, ly + 1);
      ctx.fillStyle = '#fde68a';
      ctx.font = 'bold 8px sans-serif';
      ctx.fillText(`Черга ${QUEUE_CODES[insp.q]}`, lx, ly + 15);
    } else if (insp.repairTimer > 0) {
      ctx.fillStyle = insp.dieselOn ? '#38bdf8' : '#f59e0b';
      ctx.font = 'bold 9px sans-serif';
      ctx.fillText(insp.dieselOn ? `⛽ Дизель ${Math.ceil(insp.repairTimer)}с` : `🔧 Ремонт ${Math.ceil(insp.repairTimer)}с`, lx, ly + 2);
      ctx.fillStyle = '#a89a88';
      ctx.font = 'bold 8px sans-serif';
      ctx.fillText(`Черга ${QUEUE_CODES[insp.q]}`, lx, ly + 15);
    } else {
      ctx.fillStyle = '#4ade80';
      ctx.font = 'bold 9.5px sans-serif';
      ctx.fillText('ТП У НОРМІ', lx, ly + 1);
      ctx.fillStyle = '#a89a88';
      ctx.font = 'bold 8px sans-serif';
      ctx.fillText(`Черга ${QUEUE_CODES[insp.q]}`, lx, ly + 15);
    }
    ctx.restore();

    if (ASSETS.magnifier) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const sz = r / 0.295;
      ctx.drawImage(ASSETS.magnifier, lx - sz * 0.355, ly - sz * 0.355, sz, sz);
      ctx.restore();
    } else {
      ctx.strokeStyle = '#d9a066';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(lx, ly, r, 0, Math.PI * 2); ctx.stroke();
    }
  }
}

// =========================================================================
// 11. РЕНДЕР НИЖНЕГО ПУЛЬТА, HUD, ОБУЧЕНИЯ И МОДАЛЬНЫХ ОКОН
// =========================================================================
function formatOffTimer(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function renderBottomControls() {
  const critImg = document.getElementById('criticalImg');
  const critPill = document.getElementById('criticalPill');

  let critKey = 'critical_line_button_on_closed';
  if (!sim.criticalCoverOpen) {
    critKey = sim.criticalOn ? 'critical_line_button_on_closed' : 'critical_line_button_off_closed';
  } else {
    critKey = sim.criticalOn ? 'critical_line_button_on_open' : 'critical_line_button_off_open';
  }

  if (critImg) {
    const fallbackUrl = ASSET_URLS[critKey] || ASSET_URLS.critical_line_button_off_closed || '';
    if (fallbackUrl) critImg.src = fallbackUrl;
    critImg.className = `critical-sprite feather-box ${sim.criticalCoverOpen ? 'is-open' : ''}`;
  }
  if (critPill) {
    critPill.textContent = sim.criticalOn ? 'УВІМК' : 'ВИМК!';
    critPill.className = 'critical-status-pill' + (sim.criticalOn ? '' : ' off');
  }

  const row = document.getElementById('queuesRow');
  row.innerHTML = sim.queues.map((q, idx) => {
    const sprKey = q.on ? 'queue_button_on' : 'queue_button_off';
    const src = ASSET_URLS[sprKey] || '';
    const hasThreat = sim.sectors.some(s => s.q === idx && s.threatTimer > 0);
    return `
      <div class="q-col">
        <div class="q-timer" id="qt-${idx}">${formatOffTimer(q.secOff)}</div>
        <div class="q-switch-hit ${hasThreat ? 'threat' : ''}" onclick="toggleQueue(${idx})">
          ${src ? `<img src="${src}" class="feather-box" alt="Черга ${q.code}">` : `<span>${q.on ? 'УВІМК' : 'ВИМК'}</span>`}
          <span class="q-mw-badge" id="qmw-${idx}">${getQueueMw(idx)} МВт</span>
        </div>
        <div class="deck-label">Черга ${q.code}</div>
      </div>
    `;
  }).join('');
}

function updateLiveHud() {
  const h = getHour();
  document.getElementById('clockPill').textContent =
    `${Math.floor(h).toString().padStart(2,'0')}:${Math.floor((h % 1) * 60).toString().padStart(2,'0')}`;
  document.getElementById('trustPill').textContent = `⭐ ${Math.round(sim.trust)}%`;
  document.getElementById('budgetPill').textContent = `${Math.round(sim.budget)} ₴`;

  const { gen, dem } = getGridBalance();
  document.getElementById('genVal').textContent = `${gen} МВт`;
  document.getElementById('demVal').textContent = `${dem} МВт`;
  document.getElementById('genBar').style.width = `${Math.min(100, (gen / 280) * 100)}%`;

  const fEl = document.getElementById('freqVal');
  fEl.textContent = `${sim.freq.toFixed(2)} Hz`;
  const minSafe = getDiff().minSafeFreq;
  fEl.className = 'freq-val' + (sim.freq < minSafe ? ' crit' : (sim.freq < minSafe + 0.35 || sim.freq > 50.55 ? ' warn' : ''));

  document.getElementById('bessPctVal').textContent = `${Math.round(sim.bessPct)}%`;
  document.getElementById('bessBar').style.width = `${sim.bessPct}%`;

  sim.queues.forEach((q, idx) => {
    const tEl = document.getElementById(`qt-${idx}`);
    const mEl = document.getElementById(`qmw-${idx}`);
    if (tEl) {
      tEl.textContent = formatOffTimer(q.secOff);
      tEl.className = 'q-timer' + (q.secOff > 120 ? ' urgent' : '');
    }
    if (mEl) mEl.textContent = `${getQueueMw(idx)} МВт`;
  });
}

const TUTORIAL_STEPS = [
  {
    targetId: 'zoneFreq',
    cardTop: '14%',
    title: '1. Частота мережі — 50.00 Hz',
    body: 'Тримайте баланс <b>Виробіток ≈ Навантаження</b>. Якщо частота впаде нижче критичної межі — станеться системний блекаут.'
  },
  {
    targetId: 'zoneSpeed',
    cardTop: '24%',
    title: '2. Керування часом (1x / 2x / 3x / 5x)',
    body: 'Прискорюйте зміну у <b>2, 3 або 5 разів</b>, коли мережа стабільна, і повертайте <b>1x</b> під час загроз.'
  },
  {
    targetId: 'zoneCategories',
    cardTop: '34%',
    title: '3. Будівництво, Апгрейди, Захист і ⭐ Крамниця',
    body: 'Уздовж правої стінки — <b>ТЕС</b>, <b>СЕС/ВЕС</b>, <b>Апгрейд</b>, <b>Захист</b> (включно з Куполом ППО й Антильодом) та <b>⭐ Крамниця</b>.'
  },
  {
    targetId: 'zoneQueues',
    cardTop: '28%',
    title: '4. Перемикачі черг (1.1 – 4.2)',
    body: '<b>Цифри НАД кнопкою</b> — час без світла (якщо червоніє — час вмикати).<br><b>Цифри ПІД кнопкою</b> — споживання в <b>МВт</b>.'
  },
  {
    targetId: 'zoneCritical',
    cardTop: '32%',
    title: '5. Критична лінія (УВІМК)',
    body: 'Лікарні та котельні. Кнопка <b>увімкнена й закрита кришкою</b> — не вимикайте її без крайньої потреби.'
  }
];

let tutIdx = 0;

function startTutorial(force = false) {
  if (!force && localStorage.getItem('evidkl_tut_v2') === 'done') return;
  sim.paused = true;
  document.getElementById('modalBg').classList.remove('open');
  tutIdx = 0;
  document.getElementById('tutOverlay').classList.add('open');
  renderTutorialStep();
}

function renderTutorialStep() {
  const step = TUTORIAL_STEPS[tutIdx];
  const shellRect = document.getElementById('consoleShell').getBoundingClientRect();
  const target = document.getElementById(step.targetId);
  const ring = document.getElementById('tutRing');
  const card = document.getElementById('tutCard');

  if (target) {
    const r = target.getBoundingClientRect();
    ring.style.left = `${r.left - shellRect.left - 3}px`;
    ring.style.top = `${r.top - shellRect.top - 3}px`;
    ring.style.width = `${r.width + 6}px`;
    ring.style.height = `${r.height + 6}px`;
  }

  card.style.top = step.cardTop;
  document.getElementById('tutStepBadge').textContent = `Навчання • Крок ${tutIdx + 1} з ${TUTORIAL_STEPS.length}`;
  document.getElementById('tutTitle').textContent = step.title;
  document.getElementById('tutBody').innerHTML = step.body;
  document.getElementById('tutNextBtn').textContent = tutIdx === TUTORIAL_STEPS.length - 1 ? 'Почати зміну! ⚡' : 'Далі →';
}

function nextTutorialStep() {
  SFX.play('button_press');
  tutIdx++;
  if (tutIdx >= TUTORIAL_STEPS.length) finishTutorial();
  else renderTutorialStep();
}

function finishTutorial() {
  localStorage.setItem('evidkl_tut_v2', 'done');
  document.getElementById('tutOverlay').classList.remove('open');
  if (sim.running) sim.paused = false;
}

function openHelpMenu() {
  sim.paused = true;
  document.getElementById('modalBox').innerHTML = `
    <div class="modal-title">📘 Довідник «єВідключення»</div>
    <div class="guide-list">
      <div class="guide-item"><b>⏩ Швидкість 1x / 2x / 3x / 5x</b> — керує темпом зміни.</div>
      <div class="guide-item"><b>🏭 ТЕС / ☀️ СЕС-ВЕС / ⚙️ Апгрейд / 🛡️ Захист</b> — розвиток енергосистеми на карті та оборона від атак.</div>
      <div class="guide-item"><b>🔍 Лупа</b> — клік на проблемний район відкриває «Скинути напругу», «Бригаду», «Дизель», а також екстрені <b>Імпорт з ЄС</b> і <b>Вертоліт-ремонт</b>.</div>
      <div class="guide-item"><b>⭐ Крамниця</b> — скриня бюджету, режим «Пісочниця» та пакет «Головний диспетчер» з авто-BESS.</div>
    </div>
    <button class="m-btn" onclick="closeModalResume()">▶ Повернутися за пульт</button>
    <button class="m-btn secondary" onclick="startTutorial(true)">🎓 Пройти навчання</button>
  `;
  document.getElementById('modalBg').classList.add('open');
}

function closeModalResume() {
  document.getElementById('modalBg').classList.remove('open');
  if (sim.running) sim.paused = false;
  else openRegionModal();
}

function openRegionModal() {
  sim.paused = true;
  const cityOpts = Object.entries(REGIONS_DB).map(([k, r]) =>
    `<option value="${k}" ${k === sim.regionKey ? 'selected' : ''}>${r.cityName} (${r.oblastName})</option>`
  ).join('');

  const curReg = REGIONS_DB[sim.regionKey];
  const distOpts = curReg.districts.map((d, i) =>
    `<option value="${i}" ${i === sim.districtIdx ? 'selected' : ''}>${d.name}</option>`
  ).join('');

  const steps = ['1. Твій район', '2. Усе місто', '3. Область', '4. Україна'];
  const ladderHtml = steps.map((txt, i) => {
    const n = i + 1;
    const cls = n < sim.stage ? 'done' : (n === sim.stage ? 'active' : '');
    const clickAttr = sim.sandboxUnlocked ? `onclick="sim.stage=${n}; openRegionModal();" style="cursor:pointer"` : '';
    return `<div class="l-step ${cls}" ${clickAttr}>${txt}</div>`;
  }).join('');

  const diffHtml = Object.values(DIFFICULTIES).map(d => `
    <div class="diff-opt ${!sim.sandboxActive && d.id === sim.difficultyKey ? 'selected' : ''}" onclick="sim.sandboxActive=false; sim.difficultyKey='${d.id}'; openRegionModal();">
      <b>${d.name}</b>
      <span>${d.shortDesc}</span>
    </div>
  `).join('');

  const sandboxBtnHtml = sim.sandboxUnlocked
    ? `<button class="m-btn star-m-btn" onclick="sim.sandboxActive=true; startCurrentStage(false);">🏖️ Запустити «Пісочницю» (5000 ₴, ∞)</button>`
    : `<button class="m-btn secondary" onclick="openStarsShop()">⭐ Відкрити «Пісочницю» та Крамницю</button>`;

  document.getElementById('modalBox').innerHTML = `
    <div class="modal-title">⚡ єВідключення — Налаштування зміни</div>
    <div class="ladder">${ladderHtml}</div>
    <div>
      <label class="field-lbl">1. Місто України</label>
      <select class="dark-select" onchange="sim.regionKey=this.value; sim.districtIdx=0; openRegionModal();">${cityOpts}</select>
    </div>
    <div>
      <label class="field-lbl">2. Твій район</label>
      <select class="dark-select" onchange="sim.districtIdx=parseInt(this.value,10);">${distOpts}</select>
    </div>
    <div>
      <label class="field-lbl">3. Складність зміни</label>
      <div class="diff-grid">${diffHtml}</div>
    </div>
    <button class="m-btn" onclick="sim.sandboxActive=false; startCurrentStage(false)">▶ Заступити на зміну (Етап ${sim.stage}/4)</button>
    ${sandboxBtnHtml}
    <button class="m-btn secondary" onclick="sim.sandboxActive=false; startCurrentStage(true)">🎓 Почати з навчанням</button>
  `;
  document.getElementById('modalBg').classList.add('open');
}

function startCurrentStage(forceTutorial = false) {
  SFX.unlock();
  SFX.play('button_press');
  haptic('medium');
  const diff = getDiff();
  sim.timeSec = 0;
  sim.freq = 50.0;
  sim.gridHp = 100;
  sim.trust = Math.max(88, sim.trust);
  sim.euImportTimer = 0;
  sim.revivedThisShift = false;

  if (sim.sandboxActive) {
    sim.budget = Math.max(sim.budget, 5000);
  } else if (!sim.running && sim.stage === 1) {
    sim.budget = Math.round(diff.startBudget * (sim.chiefDispatcher ? 1.25 : 1));
    sim.upgrades = {};
  }

  // Применяем подтверждённые сервером кампанейские улучшения (и не даём работать отозванным)
  if (sim.serverSynced && sim.serverEntitlements) {
    ['air_dome', 'anti_ice', 'mobile_turbine'].forEach(pid => {
      if (sim.serverEntitlements.has(pid)) {
        sim.upgrades[pid] = Math.max(sim.upgrades[pid] || 0, 1);
      } else {
        sim.upgrades[pid] = 0;
      }
    });
  }

  sim.bessMode = 'idle';
  sim.turbineOn = false;
  sim.criticalCoverOpen = false;
  sim.criticalOn = true;
  sim.nextThreatTimer = diff.threatFirstSec;
  sim.nextAttackTimer = 26;
  sim.weatherChangeTimer = 32;

  buildStageGeometry();
  syncReserveBtns();
  sim.running = true;
  sim.paused = false;
  document.getElementById('modalBg').classList.remove('open');
  const nw = WEATHERS[sim.weatherIdx];
  showIncidentBanner(nw.plate1, nw.plate2, nw.incidentShort, false, 4.2);
  setDistrictNote(sim.sandboxActive ? '🏖️ <b>Пісочниця активна!</b> Натискайте на іконку погоди, щоб змінювати її вручну.' : nw.bannerText);

  if (forceTutorial || localStorage.getItem('evidkl_tut_v2') !== 'done') {
    setTimeout(() => startTutorial(forceTutorial), 140);
  }
}

function finishStage(success, reason = '') {
  sim.running = false;
  sim.paused = true;
  const diff = getDiff();
  const box = document.getElementById('modalBox');
  if (success) {
    haptic('success');
    const chiefMult = sim.chiefDispatcher ? 1.25 : 1.0;
    const reward = Math.round((240 + sim.stage * 90) * diff.rewardMult * chiefMult);
    sim.budget += reward;
    if (sim.stage < 4) {
      const next = sim.stage + 1;
      box.innerHTML = `
        <div class="modal-title">✅ Етап ${sim.stage}/4 пройдено (${diff.name})!</div>
        <div class="modal-desc">Мережу втримано, збудовані об’єкти та апгрейди збережено! Премія: <b>+${reward} ₴</b>.<br><br>Переходимо на <b>Етап ${next}/4</b>?</div>
        <button class="m-btn" onclick="sim.stage=${next}; startCurrentStage(false);">🚀 Перейти на Етап ${next}/4</button>
      `;
    } else {
      box.innerHTML = `
        <div class="modal-title">🏆 Україна зі світлом! (${diff.name})</div>
        <div class="modal-desc">Ви пройшли всі 4 етапи від власного району до всієї країни! Довіра: <b>${Math.round(sim.trust)}%</b>.</div>
        <button class="m-btn" onclick="sim.stage=1; openRegionModal();">🔄 Нова гра / вища складність</button>
      `;
    }
  } else {
    haptic('error');
    const reviveSrc = ASSET_URLS.star_grid_revive || '';
    const reviveBlock = !sim.revivedThisShift ? `
      <div class="revive-card">
        ${reviveSrc ? `<img src="${reviveSrc}" alt="Стабілізувати мережу">` : `<div>⚡</div>`}
        <div class="tycoon-info">
          <b>Стабілізувати мережу (50.00 Hz)</b>
          <span>Повертає 68% міцності мережі, вирівнює частоту та дає 15с імпорту з ЄС, щоб дограти зміну</span>
        </div>
      </div>
      <button class="m-btn star-m-btn" onclick="buyGridRevive()">⭐ ${STAR_PRICES.grid_revive} — Стабілізувати та продовжити</button>
    ` : '';

    box.innerHTML = `
      <div class="modal-title">💀 Системний блекаут</div>
      <div class="modal-desc">${reason}</div>
      ${reviveBlock}
      <button class="m-btn" onclick="startCurrentStage(false)">🔄 Спробувати ще раз</button>
      <button class="m-btn secondary" onclick="openRegionModal()">Змінити місто / складність</button>
    `;
  }
  document.getElementById('modalBg').classList.add('open');
}

// ЗАПУСК ИГРЫ
syncStaticStarPrices();
initAllAssets();
openRegionModal();
syncUserStateFromServer();

let lastTs = performance.now();
function loop(ts) {
  const dt = Math.min(0.05, (ts - lastTs) / 1000);
  lastTs = ts;
  updateSimulation(dt);
  renderMap();
  if (sim.running) updateLiveHud();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);