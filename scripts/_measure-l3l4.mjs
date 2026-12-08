import sharp from 'sharp';
const files=['scripts/_l3l4-before-L3.png','scripts/_l3l4-after15-L3.png','scripts/_l3l4-before-L4.png','scripts/_l3l4-after15-L4.png'];
for(const f of files){
  const {data,info}=await sharp(f).removeAlpha().raw().toBuffer({resolveWithObject:true});
  let sum=0,n=0,sat=0,col=0;
  for(let k=0;k<data.length;k+=3){const r=data[k],g=data[k+1],b=data[k+2];
    sum+=0.2126*r+0.7152*g+0.0722*b;n++;
    const mx=Math.max(r,g,b),mn=Math.min(r,g,b);sat+=mx? (mx-mn)/mx:0;
    if(mx-mn>25) col++;
  }
  console.log(f.split('/').pop(), 'mean=',(sum/n).toFixed(1), 'sat=',(sat/n).toFixed(3), 'colorPx%=',(col/n*100).toFixed(1));
}
