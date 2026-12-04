import sharp from 'sharp';
for(const f of ['scripts/_l1l4-v3-L2.png','scripts/_l1l4-v3-L3.png','scripts/_l1l4-v3-L4.png']){
 const {data}=await sharp(f).removeAlpha().raw().toBuffer({resolveWithObject:true});
 let sum=0,n=0,sat=0,col=0;
 for(let k=0;k<data.length;k+=3){const r=data[k],g=data[k+1],b=data[k+2];sum+=0.2126*r+0.7152*g+0.0722*b;n++;const mx=Math.max(r,g,b),mn=Math.min(r,g,b);sat+=mx?(mx-mn)/mx:0;if(mx-mn>25)col++;}
 console.log(f.split('/').pop(),'mean=',(sum/n).toFixed(1),'sat=',(sat/n).toFixed(3),'color%=',(col/n*100).toFixed(1));
}
