// 配色与素材路径：黑色空间 + 蓝金光球 + 原版发光水母；模块点缀统一为低饱和冰蓝与香槟金。只放颜色与素材，不含交互。
import {asset} from './config';

export const T = {
  kinds: {core: '#d6bf96', folder: '#c7ccd6', post: '#b8bfd8', note: '#a9c9c0', idea: '#d2b98f', draft: '#a9c8d6', concept: '#8fbfd8', tag: '#98a6a1', ghost: '#70746f'},
  modules: {
    works: {color: '#b8bfd8', filter: 'hue-rotate(215deg) saturate(1.1)'},
    concepts: {color: '#8fbfd8', filter: 'hue-rotate(180deg) saturate(1.1)'},
    methods: {color: '#a9c9c0', filter: 'hue-rotate(118deg) saturate(1)'},
    ideas: {color: '#d2b98f', filter: 'saturate(1)'},
    drafts: {color: '#a9c8d6', filter: 'hue-rotate(158deg) saturate(1.1)'},
    agents: {color: '#c9cac5', filter: 'saturate(.35) brightness(1.06)'}
  },
  media: {orbPoster: asset('media/orb.jpg'), jelly: asset('media/jellyfish.mp4'), jellyPoster: asset('media/jellyfish.jpg')},
  pulse: {out: ['#f4f9fc', '#a6c8d8'], in: ['#fff8ec', '#d6bf96']},
  ring: ['#ff8a7e', '#c9cac5'],
  logo: ['#7d7f7c', '#d8d9d6', '#ff8a7e', '#a9aba7'],
  mini: {glow0: '#ffffff', core: '#ff6b5f', dot: '#f2f4f5', mutual: '#ff6b5f', pulseOut: '#ffffff', pulseIn: '#e3b3c4'},
  dust: ['236,236,232', '214,191,150', '200,205,210', '255,255,255'],
  canvas: {additive: true, mutual: '255,107,95', mutualIn: '232,176,196', wiki: '172,224,206', link: '205,208,204', pulseOne: '190,230,215', label: '#e6e7e3', spark: ['200,205,210', '225,228,232', '255,205,198'], glow: '66', light: '#ffffff'}
  };
