// The room the glass reflects (and, with no camera, looks through): a dark
// studio with softboxes, a barred window, light strips and a glowing horizon.
// Drawn once into a canvas and uploaded as a texture.

export function paintStudio(still) {
  const g = still.getContext('2d'), W = still.width, H = still.height;
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#050608'); sky.addColorStop(.25, '#10131a'); sky.addColorStop(.42, '#343b4a');
  sky.addColorStop(.485, '#b9c2d3'); sky.addColorStop(.497, '#eef1f7');
  sky.addColorStop(.5, '#0b0c10'); sky.addColorStop(.62, '#06070a'); sky.addColorStop(.82, '#15121a'); sky.addColorStop(1, '#3a2632');
  g.fillStyle = sky; g.fillRect(0, 0, W, H);
  // far skyline, hazed into the horizon glow
  let x = 0, seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  while (x < W) {
    const w = W * (.01 + rnd() * .028), h = H * (.01 + rnd() * rnd() * .08);
    g.fillStyle = 'rgba(22,26,36,.82)';
    g.fillRect(x, H * .497 - h, w, h);
    x += w * (.8 + rnd() * .4);
  }
  const boxes = (mirror) => {
    g.save();
    g.shadowColor = 'rgba(255,255,255,.95)'; g.shadowBlur = 80;
    g.fillStyle = mirror ? 'rgba(255,255,255,.32)' : '#fff';
    [[.05, .3, .03, .11], [.38, .24, .03, .11], [.7, .26, .03, .11]].forEach(([u, w, v, h]) => {
      const y = mirror ? H * (1 - v - h) : H * v;
      g.fillRect(W * u, y, W * w, H * h);
    });
    g.restore();
  };
  boxes(false); boxes(true);                         // ceiling softboxes + their floor reflections
  g.fillStyle = '#fff'; g.fillRect(W * .035, H * .17, W * .17, H * .3);       // big window, left
  g.fillStyle = '#1d222c';
  for (let i = 1; i < 4; i++) g.fillRect(W * (.035 + .17 * i / 4) - 5, H * .17, 10, H * .3);
  g.fillRect(W * .035, H * .32 - 5, W * .17, 10);
  g.save(); g.shadowColor = '#cfe0ff'; g.shadowBlur = 50;
  g.fillStyle = '#e6edff'; g.fillRect(W * .6, H * .15, W * .014, H * .33);    // cool strip
  g.shadowColor = '#ffc890'; g.fillStyle = '#ffdcb8'; g.fillRect(W * .86, H * .13, W * .024, H * .35); // warm strip
  g.restore();
  g.save(); g.globalAlpha = .3; g.shadowColor = '#ffc890'; g.shadowBlur = 50;
  g.fillStyle = '#ffdcb8'; g.fillRect(W * .86, H * .52, W * .024, H * .3);    // floor reflections of the strips
  g.fillStyle = '#e6edff'; g.fillRect(W * .6, H * .52, W * .014, H * .3);
  g.restore();
  const glow = g.createRadialGradient(W * .5, H * .9, 10, W * .5, H * .9, W * .32);
  glow.addColorStop(0, 'rgba(227,99,151,.6)'); glow.addColorStop(1, 'rgba(227,99,151,0)');
  g.fillStyle = glow; g.fillRect(0, H * .5, W, H * .5);
}
