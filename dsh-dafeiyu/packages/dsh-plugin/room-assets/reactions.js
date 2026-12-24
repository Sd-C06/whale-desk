// Session-only playfulness. No tap history is sent to the conversation or memory store.
function createReactions() {
  const lines = {
    bed:["嗯？","尾巴尖也有点痒。","再戳要收费了哦","一次一颗小星星。","五颗啦，我数着呢。","哼，钻被窝不理你了……（假的）","给你留了半张小毯子。"],
    sleep:["唔…别挠尾巴，让我再睡五分钟…","呼噜…小被子好暖和…","嗯呐…明天再整理嘛…","ZZZ…尾巴卷起来了…","别戳啦，梦里刚捞到小鱼干…"],
    whale:["书架上的小蓝鲸醒啦。","它刚刚朝我眨眼了。","嘘，它在练习憋气。","看，它吹了个小泡泡。","它也想听睡前故事。","今天的值班鲸就是你啦。","一大一小，刚好两条。"],
    plant:["新叶子又探出一点点。","给它挪个晒太阳的位置。","小声点，它在长个子。","这片叶子像不像我的尾巴？","今天就浇到这里啦。","再浇就要变成我的游泳池了。","给它留点时间慢慢长。"],
  };
  const taps = new Map(), recent = [];
  return (key,now=Date.now())=>{
    const pool=lines[key], times=(taps.get(key) ?? []).filter(t=>now-t<30000);
    times.push(now);
    taps.set(key,times);
    let i=(times.length-1)%pool.length;
    while (recent.includes(pool[i])) i=(i+1)%pool.length;
    recent.push(pool[i]);
    if (recent.length>5) recent.shift();
    return pool[i];
  };
}
