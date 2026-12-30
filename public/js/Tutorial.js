/**
 * Tutorial.js — 引导式新手教程
 */
import { shortestAngleDiff } from './AimDial.js';
import { BANDS, BUILD_COSTS } from './constants.js';

export const TUTORIAL_STEPS = [
  {
    title: '欢迎来到 PhyFog',
    body: '你是蓝色主光塔 P1。先联络绿色友军 P2，再从迷雾中找出红方 P3。你将用到五种电磁波、声波和四种建筑。',
    advance: 'manual',
  },
  {
    title: '界面与瞄准',
    body: '点击瞄准盘箭头可快速转向，长按圆盘可精调。教程会预选波段和方向，点击「发射」或按空格开火。只有当前视野内的空格可建设。',
    highlight: '.game-sidebar',
    advance: 'manual',
  },
  {
    title: '无线电',
    body: '向右上方（315°）的绿色 P2 发射无线电。友军收到信号后可共享你已探索的地图，还能接收消息或能量。',
    highlight: '#bandButtons',
    advance: 'bandFire',
    bandId: 'radio',
    selectBand: 'radio',
    aimAngle: 315,
  },
  {
    title: '红外线',
    body: '向正右方（0°）发射红外线，探出迷雾中的信标。红外线会短暂照亮沿途区域，侦察结束后地形仍会保留。',
    highlight: '#bandButtons',
    advance: 'bandFire',
    bandId: 'infrared',
    selectBand: 'infrared',
    aimAngle: 0,
  },
  {
    title: '可见光 · 调整能量',
    body: '可见光能量越高，伤害越大，颜色也会改变。把能量调到 8 J 或以上，准备攻击上方的练习墙。',
    highlight: '#visibleSlider',
    advance: 'visibleEnergy',
    minEnergy: 8,
    selectBand: 'visible',
  },
  {
    title: '可见光 · 发射',
    body: '向正上方（270°）的练习墙发射至少 8 J 的可见光。命中后观察墙体还剩多少生命。',
    highlight: '#btnFire',
    advance: 'bandFire',
    bandId: 'visible',
    selectBand: 'visible',
    aimAngle: 270,
    targetKey: '6,6',
  },
  {
    title: '紫外光',
    body: '向正上方（270°）发射紫外光，击碎练习墙。它消耗 20 J，基础伤害为 30。要用镜片引导紫外光，记得先给镜片镀膜。',
    highlight: '#bandButtons',
    advance: 'destroy',
    targetKey: '6,6',
    selectBand: 'ultraviolet',
    aimAngle: 270,
  },
  {
    title: '声波 · 破坏镜片',
    body: '向正左方（180°）的镜片发射声波，等波纹抵达。声波只能从主光塔发出，能震碎沿途的第一块镜片，但不能穿墙。',
    highlight: '#bandButtons',
    advance: 'destroy',
    targetKey: '2,10',
    selectBand: 'sound',
    aimAngle: 180,
  },
  {
    title: '平面镜',
    body: '已选平面镜。用圆盘调整镜面朝向，再点主塔左侧的空格放置。镜子能改变光路，请留出正右方的射击通道。',
    highlight: '.sidebar-build',
    advance: 'build',
    buildType: 'mirror',
  },
  {
    title: '透镜',
    body: '已选透镜。调整焦距后点主塔左侧的空格放置。可见光穿过透镜并命中焦圈上的目标时，伤害翻倍。',
    highlight: '.sidebar-build',
    advance: 'build',
    buildType: 'lens',
  },
  {
    title: '太阳能板',
    body: '已选太阳能板。点左侧空格放置，它会定期为你补充能量。地图上无主的太阳能板则要靠光线照射来占领。',
    highlight: '.sidebar-build',
    advance: 'build',
    buildType: 'solar',
  },
  {
    title: '进攻塔',
    body: '已选进攻塔。投入至少 20 J，点左侧空格建造，生命值为投入的一半。部署完成后可切换火力位置。',
    highlight: '.sidebar-build',
    advance: 'build',
    buildType: 'attack_tower',
  },
  {
    title: '信标',
    body: '向正右方（0°）发射至少 8 J 的可见光，占领刚才发现的信标。信标提供持续视野，注意它后面的墙和敌塔。',
    highlight: '#gameCanvas',
    advance: 'beacon',
    selectBand: 'visible',
    aimAngle: 0,
  },
  {
    title: 'γ 射线',
    body: 'γ 射线能穿过普通墙，但会被铅板完全挡住。命中造成目标最大生命一半的伤害，半血及以下直接摧毁。只能由主塔发射。',
    highlight: '#bandButtons',
    advance: 'manual',
    selectBand: 'gamma',
    aimAngle: 0,
  },
  {
    title: '消灭敌军 P3',
    body: '瞄准正右方（0°），点击发射后等待 2 秒蓄力。第一发穿墙削减 P3 一半生命，冷却后再发一束摧毁它。',
    highlight: '#aimDial',
    advance: 'enemyDead',
    enemyIndex: 2,
    selectBand: 'gamma',
    aimAngle: 0,
  },
  {
    title: '教程完成',
    body: '你已了解各波段与建筑。返回首页创建房间、导入地图，与好友联机对战吧！',
    advance: 'finish',
    nextLabel: '返回首页',
  },
];

export class Tutorial {
  constructor({ steps, overlayEl, onExit, getGame, onStepChange, getCtx }) {
    this.steps = steps;
    this.overlayEl = overlayEl;
    this.onExit = onExit;
    this.getGame = getGame;
    this.onStepChange = onStepChange;
    this.getCtx = getCtx;
    this.idx = 0;
    this._active = false;
    this._startAngle = 0;
    this._rotateBaselineSet = false;
    this._stepDone = false;

    this.spotlight = overlayEl?.querySelector('#tutorialSpotlight');
    this.stepLabel = overlayEl?.querySelector('#tutorialStepLabel');
    this.titleEl = overlayEl?.querySelector('#tutorialTitle');
    this.bodyEl = overlayEl?.querySelector('#tutorialBody');
    this.nextBtn = overlayEl?.querySelector('#tutorialNext');
    this.skipBtn = overlayEl?.querySelector('#tutorialSkip');

    this.nextBtn?.addEventListener('click', () => this.tryAdvance());
    this.skipBtn?.addEventListener('click', () => this.exit());
    if (this.spotlight) {
      window.addEventListener('resize', () => {
        if (this._active) this._positionSpotlight(this.steps[this.idx]?.highlight);
      });
    }
  }

  get active() {
    return this._active;
  }

  start() {
    this._active = true;
    this.idx = 0;
    this._rotateBaselineSet = false;
    this.overlayEl?.classList.remove('hidden');
    this._showStep(0);
  }

  exit() {
    this._active = false;
    this.overlayEl?.classList.add('hidden');
    this.onExit?.();
  }

  actionError(action) {
    if (!this._active) return null;
    const step = this.steps[this.idx];
    if (action.type === 'relocateMain' || action.type === 'surrenderVote') {
      return '教程中请保持主塔位置；可随时点击「跳过教程」退出';
    }
    if (action.type === 'switchTower' && action.towerType !== 'main') {
      return '教学射击请使用主光塔';
    }
    if (action.type !== 'build' && action.type !== 'shoot') return null;
    if (this._stepDone) return '请点击「下一步」继续';
    if (step.advance === 'build') {
      if (action.type !== 'build' || action.buildType !== step.buildType) {
        return `请先放置${BUILD_COSTS[step.buildType].label}`;
      }
      const main = this.getGame().players[0];
      if (action.y === main.towerY && action.x > main.towerX) {
        return '请留出通往信标的光路，改放在主塔左侧';
      }
      return null;
    }
    if (step.advance === 'visibleEnergy') return '请先将可见光能量调到 8 J 或以上';
    if (step.selectBand && (action.type !== 'shoot' || action.bandId !== step.selectBand)) {
      return `本步请使用${BANDS[step.selectBand].label}`;
    }
    if (action.bandId === 'visible' && action.bandEnergy < 8) return '请将可见光能量调到 8 J 或以上';
    return null;
  }

  onGameAction(action, ctx, result) {
    if (!this._active || result?.ok === false) return;
    const game = this.getGame?.();
    if (game) this._checkStep(game, ctx, action, result);
  }

  onRotate(ctx) {
    if (!this._active) return;
    const game = this.getGame?.();
    if (!game) return;
    this._checkStep(game, ctx);
  }

  tick(ctx) {
    if (!this._active) return;
    const game = this.getGame?.();
    if (!game) return;
    const step = this.steps[this.idx];
    if (step?.advance === 'rotate' && !this._rotateBaselineSet) {
      this._startAngle = game.getAimRotation(0)?.angle ?? 0;
      this._rotateBaselineSet = true;
    }
    this._checkStep(game, ctx);
  }

  _checkStep(game, ctx, action, result) {
    const step = this.steps[this.idx];
    if (!step || this._stepDone) return;

    let done = false;

    switch (step.advance) {
      case 'rotate': {
        const angle = game.getAimRotation(0)?.angle ?? 0;
        done = Math.abs(shortestAngleDiff(this._startAngle, angle)) >= (step.minRotateDelta ?? 10);
        break;
      }
      case 'bandFire': {
        if (action?.type !== 'shoot' || action.bandId !== step.bandId) break;
        if (step.bandId === 'radio') {
          done = result?.radioSent?.allyIdx === 1;
        } else if (step.bandId === 'infrared') {
          done = game.beacons.some((b) => game.isExplored(0, b.x, b.y));
        } else if (step.targetKey) {
          const target = game.cells[step.targetKey];
          done = !target || target.hp < target.maxHp;
        }
        if (!done && this.bodyEl) this.bodyEl.textContent = `未命中，请重试。${step.body}`;
        break;
      }
      case 'destroy':
        done = !game.cells[step.targetKey];
        break;
      case 'visibleEnergy':
        done = (ctx?.visibleEnergy ?? 0) >= (step.minEnergy ?? 8);
        break;
      case 'build':
        done = action?.type === 'build' && action.buildType === step.buildType;
        break;
      case 'beacon':
        done = game.beacons?.some((b) => b.owner === 0) ?? false;
        break;
      case 'enemyDead': {
        const idx = step.enemyIndex ?? 2;
        done = !game.players[idx]?.alive;
        break;
      }
      default:
        break;
    }

    if (done) this._setNextEnabled(true);
  }

  tryAdvance() {
    const step = this.steps[this.idx];
    if (!step) return;

    if (step.advance === 'finish') {
      this.exit();
      return;
    }

    if (!this._stepDone) return;

    if (this.idx >= this.steps.length - 1) {
      this.exit();
      return;
    }

    this.idx += 1;
    this._rotateBaselineSet = false;
    this._showStep(this.idx);
  }

  _showStep(i) {
    const step = this.steps[i];
    if (!step) return;

    if (this.stepLabel) {
      this.stepLabel.textContent = `${i + 1} / ${this.steps.length}`;
    }
    if (this.titleEl) this.titleEl.textContent = step.title;
    if (this.bodyEl) this.bodyEl.textContent = step.body;

    const manual = step.advance === 'manual' || step.advance === 'finish';
    this._setNextEnabled(manual);
    if (this.nextBtn) {
      this.nextBtn.textContent = step.nextLabel || (step.advance === 'finish' ? '返回首页' : '下一步');
    }

    this.onStepChange?.(step);

    const game = this.getGame?.();
    if (game) this._checkStep(game, this.getCtx?.() || {});
    if (this.spotlight) requestAnimationFrame(() => this._positionSpotlight(step.highlight));
  }

  _setNextEnabled(enabled) {
    this._stepDone = enabled;
    if (!this.nextBtn) return;
    this.nextBtn.disabled = !enabled;
    this.nextBtn.classList.toggle('disabled', !enabled);
  }

  _positionSpotlight(selector) {
    if (!this.spotlight) return;

    if (!selector) {
      this.spotlight.classList.add('hidden');
      return;
    }

    const mobile = { '#btnFire': '#btnFireTouch', '#visibleSlider': '#mobileVisibleBar' }[selector];
    const mobileEl = mobile && document.querySelector(mobile);
    const el = mobileEl?.offsetWidth ? mobileEl : document.querySelector(selector);
    const r = el?.getBoundingClientRect();
    if (!el || el.classList.contains('hidden') || !r?.width) {
      this.spotlight.classList.add('hidden');
      return;
    }

    const pad = 8;
    this.spotlight.classList.remove('hidden');
    this.spotlight.style.left = `${Math.max(0, r.left - pad)}px`;
    this.spotlight.style.top = `${Math.max(0, r.top - pad)}px`;
    this.spotlight.style.width = `${r.width + pad * 2}px`;
    this.spotlight.style.height = `${r.height + pad * 2}px`;
  }
}
