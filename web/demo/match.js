/* SYNTHETIC PERMIT RECORDS · DEMO ONLY.
 * Offline demonstration matcher: rectangle footprints are illustrative synthetic demo shapes,
 * NOT real cadastral parcels, real permits, or evidence of legal/permit status.
 */
(function(root) {
  'use strict';
  const coverageMin = .80;
  function clip(ring, bounds) {
    let pts = ring.slice(0,-1);
    const edges = [[0,bounds[0],1],[0,bounds[2],-1],[1,bounds[1],1],[1,bounds[3],-1]];
    for (const [axis,bound,side] of edges) {
      const next = [];
      pts.forEach((b,i) => {
        const a = pts[(i+pts.length-1)%pts.length];
        const ia = side*(a[axis]-bound)>=0, ib = side*(b[axis]-bound)>=0;
        if (ia!==ib) {
          const t=(bound-a[axis])/(b[axis]-a[axis]);
          const pt=[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];
          pt[axis]=bound; next.push(pt);
        }
        if (ib) next.push(b);
      });
      pts=next;
    }
    return pts;
  }
  function ringArea(pts) {
    if (pts.length<3) return 0;
    const [x,y]=pts[0];
    return Math.abs(pts.reduce((s,a,i) => {
      const b=pts[(i+1)%pts.length];
      return s+(a[0]-x)*(b[1]-y)-(b[0]-x)*(a[1]-y);
    },0))/2;
  }
  function area(g, bounds) {
    const polys=g.type==='Polygon'?[g.coordinates]:g.coordinates;
    return polys.reduce((sum,rings)=>sum+Math.max(0,rings.reduce((a,ring,i)=>
      a+(i===0?1:-1)*ringArea(bounds?clip(ring,bounds):ring),0)),0);
  }
  function match(site, permits) {
    if (site.signal !== 'possible_construction') return {status:'NOT_CHECKED',matches:[]};
    if (!site.geometry || !area(site.geometry)) return {status:'DATA_UNAVAILABLE',matches:[]};
    const total=area(site.geometry);
    const matches=permits.filter(p=>p.synthetic===true).map(p=>{
      const coverage=Math.min(1,area(site.geometry,p.bbox)/total);
      const active=p.status==='issued' && p.valid_from<=site.after && site.after<=p.valid_to;
      return {...p,coverage,active};
    }).filter(p=>p.coverage>1e-8).sort((a,b)=>b.coverage-a.coverage);
    const winner=matches.find(p=>p.active && p.coverage>=coverageMin);
    if (winner) return {status:'MATCHED',winner,matches};
    if (matches.some(p=>p.active)) return {status:'PARTIAL',matches};
    if (matches.length) return {status:'NOT_ACTIVE',matches};
    return {status:'NO_MATCH',matches};
  }
  const api={match,area,coverageMin};
  if (typeof module==='object') module.exports=api; else root.PermitDemo=api;
})(typeof globalThis==='object'?globalThis:this);
