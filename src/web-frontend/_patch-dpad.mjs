import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");

const anchor = `                {m === 'orbit' ? '环绕' : m === 'walk' ? '行走' : '飞行'}
              </button>
            ))}
          </span>
        </div>`;
const replacement = `                {m === 'orbit' ? '环绕' : m === 'walk' ? '行走' : '飞行'}
              </button>
            ))}
          </span>
        </div>
        {camMode !== 'orbit' && (
          <div style={{ ...rowStyle, alignItems: 'flex-start' }}>
            <span style={{ fontSize: 11, color: '#9fb3cc' }}>移动</span>
            <span style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {([
                ['forward', '▲ 前'],
                ['left', '◀ 左'],
                ['back', '▼ 后'],
                ['right', '▶ 右'],
              ] as const).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    (window as unknown as { __vrLab?: { pressCamera?: (a: string, on: boolean) => void } }).__vrLab?.pressCamera?.(k, true);
                  }}
                  onPointerUp={() =>
                    (window as unknown as { __vrLab?: { pressCamera?: (a: string, on: boolean) => void } }).__vrLab?.pressCamera?.(k, false)
                  }
                  onPointerLeave={() =>
                    (window as unknown as { __vrLab?: { pressCamera?: (a: string, on: boolean) => void } }).__vrLab?.pressCamera?.(k, false)
                  }
                  style={{ ...btnStyle, marginTop: 0, padding: '2px 8px', fontSize: 11 }}
                >
                  {label}
                </button>
              ))}
              {camMode === 'fly' &&
                ([
                  ['up', '⤒ 升'],
                  ['down', '⤓ 降'],
                ] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      (window as unknown as { __vrLab?: { pressCamera?: (a: string, on: boolean) => void } }).__vrLab?.pressCamera?.(k, true);
                    }}
                    onPointerUp={() =>
                      (window as unknown as { __vrLab?: { pressCamera?: (a: string, on: boolean) => void } }).__vrLab?.pressCamera?.(k, false)
                    }
                    onPointerLeave={() =>
                      (window as unknown as { __vrLab?: { pressCamera?: (a: string, on: boolean) => void } }).__vrLab?.pressCamera?.(k, false)
                    }
                    style={{ ...btnStyle, marginTop: 0, padding: '2px 8px', fontSize: 11 }}
                  >
                    {label}
                  </button>
                ))}
            </span>
          </div>
        )}`;
if (!s.includes(anchor)) throw new Error("anchor not found");
s = s.replace(anchor, replacement);
writeFileSync(p, s);
console.log("dpad added");
