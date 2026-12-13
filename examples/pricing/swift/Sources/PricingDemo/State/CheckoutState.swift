import Foundation
import Observation

@MainActor @Observable public final class CheckoutState {
    public var basket: Basket
    public var total: Decimal
    public var isPaying: Bool
    public var receipt: UUID?
    private let paymentGateway: any PaymentGateway

    public init(paymentGateway: any PaymentGateway, basket: Basket = Basket(items: []), total: Decimal = 0, isPaying: Bool = false, receipt: UUID? = nil) {
        self.paymentGateway = paymentGateway
        self.basket = basket
        self.total = total
        self.isPaying = isPaying
        self.receipt = receipt
    }

    public func add(item: Item) {
        basket.items.append(item)
        // basketTotal throws only for an invalid discount percent; keep the previous total then.
        total = (try? Pricing.basketTotal(basket: basket)) ?? total
    }

    public func pay() async {
        guard !basket.items.isEmpty, !isPaying else { return }
        isPaying = true
        defer { isPaying = false }
        do {
            receipt = try await paymentGateway.charge(amount: total)
        } catch {
            // The spec defines no failure state; the receipt stays unchanged.
        }
    }
}
