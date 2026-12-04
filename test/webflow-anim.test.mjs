// Every kind of Webflow animation the migration and the rebuild read (4 Dec 2026, after Mailpool's hero zoom on scroll
// was not rebuilt): Classic interactions (IX2) with each trigger and each action type, Interactions with GSAP (IX3),
// and the components' own transitions. Run: node --test action/test/webflow-anim.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIx, parseIx3, ixFor, ix3For, wfComponentsFx, webflowFx, wfProps } from '../src/inventory.mjs';

// the triggers in Webflow's IX2 engine (its eventTypeId constants)
const EVENTS = ['MOUSE_CLICK', 'MOUSE_SECOND_CLICK', 'MOUSE_DOWN', 'MOUSE_UP', 'MOUSE_OVER', 'MOUSE_OUT', 'MOUSE_MOVE', 'MOUSE_MOVE_IN_VIEWPORT', 'SCROLL_INTO_VIEW', 'SCROLL_OUT_OF_VIEW', 'SCROLLING_IN_VIEW', 'PAGE_START', 'PAGE_FINISH', 'PAGE_SCROLL', 'PAGE_SCROLL_DOWN', 'PAGE_SCROLL_UP', 'TAB_ACTIVE', 'TAB_INACTIVE', 'NAVBAR_OPEN', 'NAVBAR_CLOSE', 'DROPDOWN_OPEN', 'DROPDOWN_CLOSE', 'SLIDER_ACTIVE', 'SLIDER_INACTIVE', 'COMPONENT_ACTIVE', 'COMPONENT_INACTIVE', 'ECOMMERCE_CART_OPEN', 'ECOMMERCE_CART_CLOSE'];
// the action types (actionTypeId constants), with a config and what it must say
const ACTIONS = {
  STYLE_OPACITY: [{ value: 0.5 }, { opacity: 0.5 }],
  TRANSFORM_MOVE: [{ xValue: 10, yValue: -20, xUnit: 'px', yUnit: '%' }, { x: 10, y: '-20%' }],
  TRANSFORM_SCALE: [{ xValue: 1.1, yValue: 1.1 }, { scale: 1.1 }],
  TRANSFORM_ROTATE: [{ zValue: 45 }, { rotate: 45 }],
  TRANSFORM_SKEW: [{ xValue: 5 }, { skewX: 5 }],
  STYLE_FILTER: [{ filters: [{ type: 'blur', value: 4 }] }, { blur: '4px' }],
  STYLE_FONT_VARIATION: [{ fontVariations: [{ type: 'wght', value: 700 }] }, { 'font-variation wght': 700 }],
  STYLE_SIZE: [{ widthValue: 50, widthUnit: '%', heightUnit: 'AUTO' }, { width: '50%', height: 'auto' }],
  STYLE_BACKGROUND_COLOR: [{ rValue: 1, gValue: 2, bValue: 3, aValue: 1 }, { background: 'rgba(1,2,3,1)' }],
  STYLE_TEXT_COLOR: [{ rValue: 1, gValue: 2, bValue: 3 }, { color: 'rgba(1,2,3,1)' }],
  STYLE_BORDER: [{ rValue: 9, gValue: 9, bValue: 9, aValue: 0.5 }, { borderColor: 'rgba(9,9,9,0.5)' }],
  STYLE_BOX_SHADOW: [{ xValue: 0, yValue: 4, blurValue: 12, spreadValue: 0, rValue: 0, gValue: 0, bValue: 0, aValue: 0.2 }, { boxShadow: '0px 4px 12px 0px rgba(0,0,0,0.2)' }],
  GENERAL_DISPLAY: [{ value: 'flex' }, { display: 'flex' }],
  GENERAL_COMBO_CLASS: [{ value: 'is-open', operation: 'addClass' }, { 'class added': 'is-open' }],
  PLUGIN_LOTTIE: [{ value: 100 }, { lottie: '100%' }],
  PLUGIN_LOTTIE_EFFECT: [{ value: 'play' }, { lottie: 'play' }],
  PLUGIN_RIVE: [{ value: 'hover' }, { rive: 'hover' }],
  PLUGIN_SPLINE: [{ value: { rotationY: 90 } }, { 'spline rotationY': 90 }],
  PLUGIN_VARIABLE: [{ value: { variable: 'brand', value: '#fff' } }, { 'variable brand': '#fff' }],
  OBJECT_VALUE: [{ value: 3 }, { value: 3 }],
  GENERAL_LOOP: [{}, { loop: 'repeats' }],
};

test('every IX2 action type becomes values', () => {
  for (const [type, [config, want]] of Object.entries(ACTIONS)) assert.deepEqual(wfProps({ actionTypeId: type, config }), want, type);
});

const lit = (o) => JSON.stringify(o);
const ix2js = (events, actionLists) => `Webflow.require("ix2").init(${lit({ events, actionLists })});`;
const page = (body) => `<html data-wf-page="pg"><body>${body}</body></html>`;

test('every IX2 trigger is kept, with words for it', () => {
  const events = Object.fromEntries(EVENTS.map((t, i) => [`e-${i}`, { id: `e-${i}`, eventTypeId: t, action: { config: { actionListId: 'a' } }, target: { id: 'pg|el', appliesTo: 'ELEMENT' } }]));
  const ix = parseIx(ix2js(events, { a: { id: 'a', actionItemGroups: [{ actionItems: [{ actionTypeId: 'STYLE_OPACITY', config: { duration: 300, value: 1 } }] }] } }));
  const a = ixFor(ix, page('<div data-w-id="el" class="box">x</div>'));
  assert.equal(a.n, EVENTS.length, 'none dropped');
  for (const g of a.fx) assert.doesNotMatch(g.on, /_/, `a word, not a constant: ${g.on}`);
});

test('scroll and cursor effects: every keyframe, each axis, per element, per width', () => {
  const ix = parseIx(ix2js({
    s: { id: 's', eventTypeId: 'SCROLLING_IN_VIEW', mediaQueries: ['main', 'medium'], action: { config: { actionListId: 'a' } }, target: { id: 'pg|hero', appliesTo: 'ELEMENT' } },
    m: { id: 'm', eventTypeId: 'MOUSE_MOVE', action: { config: { actionListId: 'b' } }, target: { id: 'pg|hero', appliesTo: 'ELEMENT' } },
  }, {
    a: { id: 'a', continuousParameterGroups: [{ id: 'p', type: 'SCROLL_PROGRESS', continuousActionGroups: [
      { keyframe: 0, actionItems: [{ actionTypeId: 'TRANSFORM_SCALE', config: { xValue: 0.8, yValue: 0.8 } }, { actionTypeId: 'STYLE_OPACITY', config: { value: 0, target: { id: 'pg|glow' } } }] },
      { keyframe: 50, actionItems: [{ actionTypeId: 'TRANSFORM_SCALE', config: { xValue: 1.05, yValue: 1.05 } }] },
      { keyframe: 100, actionItems: [{ actionTypeId: 'TRANSFORM_SCALE', config: { xValue: 1, yValue: 1, easing: 'easeInOut' } }, { actionTypeId: 'STYLE_OPACITY', config: { value: 1, target: { id: 'pg|glow' } } }] },
    ] }] },
    b: { id: 'b', continuousParameterGroups: [
      { id: 'x', type: 'MOUSE_X', continuousActionGroups: [{ keyframe: 0, actionItems: [{ actionTypeId: 'TRANSFORM_MOVE', config: { xValue: -10 } }] }, { keyframe: 100, actionItems: [{ actionTypeId: 'TRANSFORM_MOVE', config: { xValue: 10 } }] }] },
      { id: 'y', type: 'MOUSE_Y', continuousActionGroups: [{ keyframe: 0, actionItems: [{ actionTypeId: 'TRANSFORM_MOVE', config: { yValue: -10 } }] }, { keyframe: 100, actionItems: [{ actionTypeId: 'TRANSFORM_MOVE', config: { yValue: 10 } }] }] },
    ] },
  }));
  const a = ixFor(ix, page('<div data-w-id="hero" class="hero-illu">x</div><div data-w-id="glow" class="glow">g</div>'));
  const hero = a.fx.find((g) => g.sel === '.hero-illu' && /scroll/.test(g.on));
  assert.deepEqual(hero.kf, [{ at: 0, scale: 0.8 }, { at: 50, scale: 1.05 }, { at: 100, scale: 1 }]);
  assert.equal(hero.only, 'desktop, tablet');
  assert.deepEqual(hero.e, [0.42, 0, 0.58, 1]);
  assert.deepEqual(a.fx.find((g) => g.sel === '.glow').to, { opacity: 1 }, 'another element moved by the same scroll');
  assert.deepEqual(a.fx.filter((g) => /cursor/.test(g.on)).map((g) => g.axis), ['horizontal', 'vertical']);
});

test('sequences keep their steps in order', () => {
  const ix = parseIx(ix2js({ h: { id: 'h', eventTypeId: 'MOUSE_OVER', action: { config: { actionListId: 'w', playInReverse: true } }, target: { id: 'pg|icon', appliesTo: 'ELEMENT' } } }, {
    w: { id: 'w', actionItemGroups: [
      { actionItems: [{ actionTypeId: 'TRANSFORM_ROTATE', config: { duration: 100, zValue: 10 } }] },
      { actionItems: [{ actionTypeId: 'TRANSFORM_ROTATE', config: { duration: 200, zValue: -10 } }] },
      { actionItems: [{ actionTypeId: 'TRANSFORM_ROTATE', config: { duration: 100, zValue: 0 } }] },
    ] },
  }));
  const g = ixFor(ix, page('<span data-w-id="icon" class="icon">i</span>')).fx[0];
  assert.deepEqual(g.seq, [{ at: 0, rotate: 10, d: 0.1 }, { at: 0.1, rotate: -10, d: 0.2 }, { at: 0.3, rotate: 0, d: 0.1 }]);
  assert.equal(g.reverse, true);
});

test('Interactions with GSAP (IX3): triggers, ScrollTrigger, targets, timing, stagger, SplitText', () => {
  const js = `var ix3=1;window.addEventListener("DOMContentLoaded",function(){let e=Webflow.require("ix3");e.ready().then(()=>{let t=e.getInstance();t&&(t.register([{id:"i-1",version:1,name:"Load",triggers:[["wf:load",{delay:.4,controlType:"load"}]],timelineIds:["t-1"]},{id:"i-2",version:1,name:"Scroll",triggers:[["wf:scroll",{controlType:"scroll",scrollTriggerConfig:{start:"20% 100%",end:"80% top",scrub:.8}},["wf:body",""]]],timelineIds:["t-2"]},{id:"i-3",version:1,triggers:[["wf:hover",{pluginConfig:{type:"mouseenter"}},["wf:class","nav-item"]],["wf:hover",{control:"reverse",pluginConfig:{type:"mouseleave"}},["wf:class","nav-item"]]],timelineIds:["t-3"]},{id:"i-4",version:1,triggers:[["wf:click",{},["wf:class","elsewhere"]]],timelineIds:["t-1"]}],[{id:"t-1",actions:[{id:"a",name:"Title in",targets:[["wf:class","title"]],timing:{duration:.6,position:1.3,ease:4,stagger:{amount:.4,from:"center"}},tt:2,properties:{"wf:transform":{opacity:["0%","100%"],y:["200px","0px"]}},splitText:"chars"}]},{id:"t-2",actions:[{id:"b",name:"Zoom",targets:[["wf:class","img"]],timing:{duration:2},tt:2,properties:{"wf:transform":{width:["20vw","62vh"]}}}]},{id:"t-3",actions:[{id:"c",name:"Line",targets:[["wf:trigger-only",["",["descendants",".line"]]]],timing:{duration:.25},tt:2,properties:{"wf:transform":{x:["-100%","0%"]}}}]}]))})});`;
  const ix3 = parseIx3(js);
  assert.equal(ix3.interactions.length, 4);
  const a = ix3For(ix3, page('<h1 class="title">T</h1><img class="img"><a class="nav-item"><i class="line"></i></a>'));
  assert.equal(a.by, 'webflow-gsap');
  assert.deepEqual(a.fx[0], { on: 'page load after 0.4 s', sel: '.title', n: 1, from: { opacity: '0%', y: '200px' }, to: { opacity: '100%', y: '0px' }, d: 0.6, dl: 1.3, e: 'power1.inOut', stagger: '0.4 s in all from center', split: 'chars', name: 'Title in' });
  assert.match(a.fx[1].on, /tied to scroll, smoothing 0\.8s\) from “20% 100%” to “80% top”/);
  assert.equal(a.fx[2].sel, '.nav-item → .line inside it');
  assert.match(a.fx[2].on, /hover end \(plays back\)/);
  assert.equal(a.n, 3, 'a click on a class this page does not have is left out');
});

test('components: slider, tabs, menu, dropdown, Lottie', () => {
  const fx = wfComponentsFx(page('<div class="w-slider" data-animation="cross" data-duration="500" data-autoplay="true" data-delay="3000" data-infinite="true"></div><div class="tabs w-tabs" data-duration-in="300" data-duration-out="100" data-easing="ease"></div><div class="nav w-nav" data-animation="over-right" data-duration="400"></div><div class="w-dropdown" data-hover="true" data-delay="200"></div><div data-animation-type="lottie" data-src="https://x/a.json" data-loop="1" data-autoplay="1"></div>'));
  assert.deepEqual(fx.map((g) => g.on), ['slider', 'tab change', 'mobile menu opens', 'dropdown on hover', 'plays by itself']);
  assert.equal(fx[0].d, 0.5); assert.equal(fx[0].autoplay, 'every 3 s'); assert.equal(fx[1].out, 0.1); assert.match(fx[4].effect, /lottie https:\/\/x\/a\.json/);
});

test('both engines and the components on one page', () => {
  const ix2 = parseIx(ix2js({ e: { id: 'e', eventTypeId: 'SCROLL_INTO_VIEW', action: { config: { actionListId: 'a' } }, target: { selector: '.card', appliesTo: 'CLASS' } } }, { a: { id: 'a', actionItemGroups: [{ actionItems: [{ actionTypeId: 'STYLE_OPACITY', config: { duration: 400, value: 1 } }] }] } }));
  const a = webflowFx({ ix2, ix3: null }, page('<div class="card"></div><div class="w-slider"></div>'));
  assert.deepEqual(a.fx.map((g) => g.on), ['scrolled into view', 'slider']);
  assert.equal(webflowFx(null, page('<p>nothing</p>')), null);
});

test('IX3 targets by attribute, selector and relation to the trigger (webflow.com, 4 Dec 2026)', () => {
  const js = `ix3;t.register([{id:"i-1",triggers:[["wf:scroll",{scrollTriggerConfig:{start:"top 95%",end:"bottom top"}},["wf:attribute","[data-anim=\\"small-1\\"]"]]],timelineIds:["t-1"]},{id:"i-2",triggers:[["wf:click",{},["wf:class",["mm_btn-wrap"],{relationship:"none"}]]],timelineIds:["t-2"]},{id:"i-3",triggers:[["wf:load",{}],["wf:click",{},["wf:attribute","[data-anim=\\"absent\\"]"]]],timelineIds:["t-3"]}],[{id:"t-1",actions:[{id:"a",targets:[["wf:trigger-only",""]],timing:{duration:.75,ease:7},properties:{"wf:transform":{autoAlpha:["0%","100%"]}}}]},{id:"t-2",actions:[{id:"b",targets:[["wf:class",["mm-button-icon.cc-open"],{relationship:"within"}]],timing:{duration:.3},properties:{"wf:transform":{rotate:[0,45]}}},{id:"c",targets:[["wf:selector",".exploded-site.is-1",{relationship:"next-to"}]],timing:{duration:.3},properties:{"wf:transform":{y:["0%","-10%"]}}}]},{id:"t-3",actions:[{id:"d",targets:[["wf:class","nowhere"]],timing:{duration:1},properties:{"wf:transform":{opacity:["0%","100%"]}}}]}]);`;
  const a = ix3For(parseIx3(js), page('<div data-anim="small-1">x</div><a class="mm_btn-wrap"><i class="mm-button-icon cc-open"></i></a><div class="exploded-site is-1"></div>'));
  assert.deepEqual(a.fx.map((g) => g.sel), ['[data-anim="small-1"]', '.mm-button-icon.cc-open inside .mm_btn-wrap', '.exploded-site.is-1 next to .mm_btn-wrap']);
  assert.equal(a.fx[0].e, 'power2.out');
  assert.equal(a.fx.length, 3, 'an element this page does not have is left out');
});
