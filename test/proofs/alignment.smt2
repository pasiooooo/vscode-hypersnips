; z3 -smt2 test/proofs/alignment.smt2. Each query negates the stated invariant.
; Variables range over arbitrary mathematical integers, not a sample of small documents.
(set-logic QF_LIA)
(define-fun imin ((a Int) (b Int)) Int (ite (< a b) a b))
(define-fun caret ((x Int) (s Int) (e Int) (k Int)) Int
  (ite (> x e) (+ x k (- s e)) (ite (>= x s) (+ s (imin (- x s) k)) x)))
(declare-const n Int) (declare-const s Int) (declare-const e Int) (declare-const k Int)
(declare-const x Int) (declare-const y Int) (declare-const b Int)
(assert (and (<= 0 s e n) (>= k 0) (<= 0 x y n) (>= b 0)))

(echo "single edit: bounds and monotonicity")
(push) (assert (not (<= 0 (caret x s e k) (caret y s e k) (+ n k (- s e)))))
(set-info :status unsat) (check-sat) (pop)

(echo "prefix translation leaves the caret beside its content")
(push) (assert (not (= (caret (+ x b) (+ s b) (+ e b) k) (+ b (caret x s e k)))))
(set-info :status unsat) (check-sat) (pop)

(echo "both edit boundaries retain left affinity")
(push) (assert (not (and (= (caret s s e k) s) (= (caret e s e k) (+ s (imin (- e s) k))))))
(set-info :status unsat) (check-sat) (pop)

(declare-const t Int) (declare-const u Int) (declare-const j Int)
(define-fun batch2 ((p Int)) Int (- (+ (caret p s e k) (caret p t u j)) p))
(echo "two original-coordinate edits: bounds and monotonicity, even at a shared boundary")
(push) (assert (and (<= e t u n) (>= j 0)))
(assert (not (<= 0 (batch2 x) (batch2 y) (+ n k j (- s e) (- t u)))))
(set-info :status unsat) (check-sat) (pop)

(echo "environment lookup: a later close with a no-later opener cannot be shorter")
(push) (assert (and (<= t s x e) (<= e u) (< (- u t) (- e s))))
(set-info :status unsat) (check-sat) (pop)

(echo "disjoint gaps stay in bounds when translated back to the source")
(push) (assert (<= s x y e))
(assert (not (<= b (+ b s) (+ b x) (+ b y) (+ b e) (+ b n))))
(set-info :status unsat) (check-sat) (pop)

(echo "piece cursor: every consume step advances and overshoots neither bound")
(push) (assert (and (< x y) (<= 0 t) (< t u)))
(define-fun step () Int (imin (- y x) (- u t)))
(assert (not (and (> step 0) (<= (+ x step) y) (<= (+ t step) u) (or (= (+ x step) y) (= (+ t step) u)))))
(set-info :status unsat) (check-sat) (pop)

(echo "backslash-run induction: base and one-character parity step")
(push) (assert (not (and (= (mod 0 2) 0) (= (= (mod (+ k 1) 2) 1) (= (mod k 2) 0)))))
(set-info :status unsat) (check-sat) (pop)

; lastSaveId consumes an increasing, safe integer before disk I/O (even on a failed save).
; One live panel only. The incoming ID, old high-water mark and next request need no numeric bound here.
(define-fun consume-id ((last Int) (id Int)) Int (ite (> id last) id last))
(echo "save replay: no later request can make a consumed ID writable again")
(push) (assert (> k s)) (assert (> k (consume-id (consume-id s k) j)))
(set-info :status unsat) (check-sat) (pop)

(echo "counterexample to injectivity: deleting two code units collapses distinct carets")
(push) (assert (and (= s 0) (= e 2) (= k 0) (= x 0) (= y 1) (= (caret x s e k) (caret y s e k))))
(set-info :status sat) (check-sat) (get-value (s e k x y (caret x s e k) (caret y s e k))) (pop)
