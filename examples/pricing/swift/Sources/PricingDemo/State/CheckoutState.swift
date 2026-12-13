import Foundation
import Observation

@MainActor @Observable public final class CheckoutState {
    public var basket: Basket
    public var total: Decimal
    public var isPaying: Bool

    public init(basket: Basket = Basket(items: []), total: Decimal = 0, isPaying: Bool = false) {
        self.basket = basket
        self.total = total
        self.isPaying = isPaying
    }

    public func add(item: Item) {
        basket.items.append(item)
        // basketTotal throws only for an invalid discount percent; keep the previous total then.
        total = (try? Pricing.basketTotal(basket: basket)) ?? total
    }

    public func pay() {
        guard !basket.items.isEmpty else { return }
        isPaying = true
    }
}
